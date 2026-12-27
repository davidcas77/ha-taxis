import { memo } from "react";

import type { PanelRoom } from "../../../shared/panel.ts";
import { automationText, PauseButton } from "./automation-line.tsx";
import { useNow, usePanel, useStatus } from "./hooks.ts";
import { alertText, lampStrength, openText, roomLight, sliderTargets, switchTargets, temperatureText, unavailable } from "./model.ts";
import { Slider, Switch } from "./parts.tsx";
import { Readings } from "./readings.tsx";
import { useRoom } from "./room-data.ts";

export const RoomCard = memo(function RoomCard({ room }: { room: PanelRoom }) {
  const { h, inventory, act } = usePanel();
  const loaded = useStatus().loaded;
  const now = useNow();
  const { lookup, states, summary, gone } = useRoom(room);
  const light = roomLight(room, lookup);
  const strength = lampStrength(light.on, light.brightness);

  const playing = summary.playing[0] && states[summary.playing[0]]?.a.media_title;
  const heating = room.climate.map((c) => states[c.entityId]?.a).find((a) => a?.hvac_action === "heating");
  const open = openText(summary.open, (id) => h.entities[id]?.deviceClass ?? null);
  const doing = [
    summary.occupied ? "Occupied" : null,
    summary.playing.length ? (typeof playing === "string" && playing ? `Playing ${playing}` : "Playing") : null,
    summary.heating ? (typeof heating?.temperature === "number" ? `Heating to ${temperatureText(heating.temperature)}` : "Heating") : null,
    open,
  ].filter(Boolean);

  const toggle = () => {
    const on = light.on === 0;
    const targets = switchTargets(room, inventory, on).filter((id) => !unavailable(lookup(id)));
    void act(on ? "on" : "off", targets, undefined, room.name);
  };

  // "Manual" says nothing about a room with nothing to control or automate.
  const nothing = summary.automation === "manual" && !light.ids.length && !room.automations.length;
  // Not "Manual" either while the user's own automations are still being looked up.
  const unsaid = nothing || (summary.automation === "manual" && room.unsure);
  const said = [
    ...summary.alerts.map((id) => ({ text: alertText(h.entities[id]?.deviceClass ?? null), alert: true })),
    ...[...doing, loaded && gone ? "Unavailable" : null, unsaid ? null : automationText(summary, now)]
      .filter((text): text is string => Boolean(text))
      .map((text) => ({ text, alert: false })),
  ];
  return (
    <li
      data-room={room.areaId}
      className={`panel-card flex min-w-0 flex-col gap-1 rounded-xl border border-line px-3 py-2.5 ${light.on ? "panel-lit" : ""} ${loaded && gone ? "opacity-60" : ""}`}
      style={{ backgroundColor: strength ? `color-mix(in srgb, var(--lamp) ${strength}%, var(--surface))` : "var(--surface)" }}
    >
      <div className="flex h-6 min-w-0 items-center justify-between gap-2">
        <h3 className="min-w-0 text-base font-semibold">
          <a href={`#control/${encodeURIComponent(room.areaId)}`} className="-my-2.5 flex h-11 items-center rounded-md hover:underline">
            <span className="truncate">{room.name}</span>
          </a>
        </h3>
        <Readings summary={summary} />
      </div>
      {/* The line is held while "Manual" is being looked into, so nothing below jumps when it arrives. */}
      {(said.length > 0 || room.pause || (!nothing && room.unsure)) && (
        <div className="flex min-h-5 items-center gap-2">
          <p className="min-w-0 flex-1 text-[13px] leading-5 text-muted tabular-nums">
            {said.map((part, i) => (
              <span key={part.text}>
                {i > 0 && " · "}
                <span className={part.alert ? "font-medium text-danger" : ""}>{part.text}</span>
              </span>
            ))}
          </p>
          <PauseButton room={room} summary={summary} states={states} />
        </div>
      )}
      {light.ids.length > 0 && (
        <div className="-my-1 flex min-w-0 items-center gap-2">
          <Switch label={`${room.name} lights`} checked={light.on > 0} disabled={!loaded || !light.usable} onToggle={toggle} />
          {light.dimmable && (
            <Slider
              label={`${room.name} brightness`}
              min={1}
              empty={!light.on}
              value={light.on ? (light.brightness ?? 100) : 1}
              valueText={(v) => `${v} percent`}
              disabled={!loaded || !light.usable}
              onSet={(v) => act("brightness", sliderTargets(room, inventory, lookup), v, room.name)}
            />
          )}
        </div>
      )}
    </li>
  );
});
