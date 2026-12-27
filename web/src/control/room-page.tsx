import { ArrowLeft } from "lucide-react";

import { shortName, type PanelControl, type PanelRoom } from "../../../shared/panel.ts";
import { automationText, PauseButton } from "./automation-line.tsx";
import { useNow, usePanel } from "./hooks.ts";
import { alertText, unavailable } from "./model.ts";
import { Blocks, PanelSection, tileGrid } from "./parts.tsx";
import { Readings } from "./readings.tsx";
import { useRoom } from "./room-data.ts";
import { ControlRow, ReadingRow } from "./row.tsx";

const link = "inline-flex min-h-11 items-center gap-1.5 self-start rounded-md font-medium text-accent hover:underline";

export const BackToControl = () => (
  <a href="#control" className={link}>
    <ArrowLeft className="size-4" aria-hidden />
    All rooms
  </a>
);

export function RoomPage({ room }: { room: PanelRoom }) {
  const { h } = usePanel();
  const { states, summary } = useRoom(room);
  const now = useNow();
  const name = (id: string) => shortName(h.entities[id]?.name ?? id, room.name);
  const sections: [string, PanelControl[]][] = [
    ["Lights", room.lights],
    ["Climate", room.climate],
    ["Covers", room.covers],
    ["Media", room.media],
    ["Switches", room.switches],
    ["Locks and valves", room.locks],
    ["Vacuums", room.vacuums],
    ["Scenes and scripts", room.scenes],
  ];
  // What can't be reached goes last in its section.
  const last = <T,>(list: T[], id: (item: T) => string) => [...list].sort((a, b) => Number(unavailable(states[id(a)])) - Number(unavailable(states[id(b)])));
  const readings = last([...new Set([...room.readings.openings, ...room.readings.alerts, ...room.readings.illuminance])], (id) => id);
  const automations: PanelControl[] = room.automations.map((a) => ({ entityId: a.entityId, name: a.name, domain: "automation", deviceClass: null }));
  const running = (taxis: boolean) => room.automations.some((a) => a.taxis === taxis && states[a.entityId]?.s === "on");
  const notLive = room.automations.some((a) => a.taxis && states[a.entityId]?.s === "off")
    ? "Some Taxis automations here are switched off."
    : running(true) && running(false)
      ? "Your own automations and Taxis automations both run this room."
      : null;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <BackToControl />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-xl font-semibold tracking-tight">{room.name}</h1>
          <Readings summary={summary} />
          <div className="flex items-center gap-2">
            {!(summary.automation === "manual" && room.unsure) && <p className="text-[13px] text-muted tabular-nums">{automationText(summary, now)}</p>}
            <PauseButton room={room} summary={summary} states={states} />
          </div>
        </div>
        {summary.alerts.map((id) => (
          <p key={id} className="font-medium text-danger">
            {alertText(h.entities[id]?.deviceClass ?? null)}: {name(id)}
          </p>
        ))}
      </div>
      <Blocks
        blocks={[
          ...sections.map(([title, list]) => ({
            key: title,
            count: list.length,
            node: (
              <PanelSection title={title}>
                <ul className={`${tileGrid} items-start`}>
                  {last(list, (c) => c.entityId).map((control) => (
                    <ControlRow key={control.entityId} control={control} room={room.name} star />
                  ))}
                </ul>
              </PanelSection>
            ),
          })),
          {
            key: "Readings",
            count: readings.length,
            node: (
              <PanelSection title="Readings">
                <ul className={`${tileGrid} items-start`}>
                  {readings.map((id) => (
                    <ReadingRow key={id} entityId={id} name={name(id)} />
                  ))}
                </ul>
              </PanelSection>
            ),
          },
          {
            key: "Automations",
            count: automations.length,
            node: (
              <PanelSection title="Automations">
                <ul className={`${tileGrid} items-start`}>
                  {last(automations, (c) => c.entityId).map((control) => (
                    <ControlRow key={control.entityId} control={control} room={room.name} star />
                  ))}
                </ul>
                {notLive && (
                  <p className="text-[13px] text-muted">
                    {notLive}{" "}
                    <a href="#automations/live" className="inline-flex min-h-11 items-center font-medium text-accent hover:underline">
                      Go live
                    </a>
                  </p>
                )}
              </PanelSection>
            ),
          },
        ].filter((block) => block.count > 0)}
      />
      <a href={`#guide/${encodeURIComponent(room.areaId)}`} className={link}>
        Set up this room
      </a>
    </div>
  );
}
