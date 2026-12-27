import { ArrowLeft } from "lucide-react";
import { useState } from "react";

import { shortName, type PanelControl, type PanelRoom, type RoomSummary, type Section } from "../../../shared/panel.ts";
import { automationText, PauseButton } from "./automation-line.tsx";
import { useNow, usePanel, useStatus } from "./hooks.ts";
import { LiveStatus } from "./live-status.tsx";
import { alertText, unavailable } from "./model.ts";
import { Blocks, PanelSection, Press, tileGrid } from "./parts.tsx";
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

const KINDS: [Section, string][] = [
  ["lights", "Lights"],
  ["climate", "Climate"],
  ["covers", "Covers"],
  ["media", "Media"],
  ["switches", "Switches"],
  ["locks", "Locks and valves"],
  ["vacuums", "Vacuums"],
  ["scenes", "Scenes and scripts"],
];

function KindList({ list, room, most = Infinity }: { list: PanelControl[]; room?: string; most?: number }) {
  const [all, setAll] = useState(false);
  return (
    <>
      <ul className={`${tileGrid} items-start`}>
        {(all ? list : list.slice(0, most)).map((control) => (
          <ControlRow key={control.entityId} control={control} room={room} star />
        ))}
      </ul>
      {!all && list.length > most && (
        <Press className="self-start" onClick={() => setAll(true)}>
          Show all {list.length}
        </Press>
      )}
    </>
  );
}

/** Controls under a heading for each kind, for one room or for what has none; `most` of each until asked. */
export const kindBlocks = (of: (kind: Section) => PanelControl[], room?: string, most?: number) =>
  KINDS.map(([kind, title]) => {
    const list = of(kind);
    return {
      key: title,
      count: list.length,
      node: (
        <PanelSection title={title}>
          <KindList list={list} room={room} most={most} />
        </PanelSection>
      ),
    };
  });

const EXPLAINED: Record<RoomSummary["automation"], string> = {
  automatic: "Taxis runs this room.",
  paused: "Taxis is waiting until you resume.",
  "by-hand": "You used a switch. Taxis waits, then takes over again.",
  "your-own": "Your own automations run this room.",
  manual: "No automation runs just this room.",
};

export function RoomPage({ room }: { room: PanelRoom }) {
  const { h } = usePanel();
  const { states, summary } = useRoom(room);
  const now = useNow();
  const loaded = useStatus().loaded;
  // Not "Manual" while the user's own automations are still being looked up.
  const unsaid = summary.automation === "manual" && room.unsure;
  const manual = loaded && !unsaid && summary.automation === "manual";
  const setUp = (className: string) => (
    <a href={`#guide/${encodeURIComponent(room.areaId)}`} className={`${link} ${className}`}>
      Set up this room
    </a>
  );
  const name = (id: string) => shortName(h.entities[id]?.name ?? id, room.name);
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
        {/* Shares the link's row, which is tall enough for two lines: nothing below moves. */}
        <div className="flex items-center gap-3">
          <BackToControl />
          <LiveStatus className="min-w-0 flex-1 text-right text-[13px] leading-5" />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-xl font-semibold tracking-tight">{room.name}</h1>
          <Readings summary={summary} />
          <div className="flex items-center gap-2">
            {!unsaid && <p className="text-[13px] text-muted tabular-nums">{automationText(summary, now)}</p>}
            <PauseButton room={room} summary={summary} states={states} />
          </div>
        </div>
        <div className="flex min-h-5 flex-wrap items-center gap-x-2 text-[13px] leading-5 text-muted">
          {loaded && !unsaid && <p>{EXPLAINED[summary.automation]}</p>}
          {manual && setUp("-my-3 min-w-11")}
        </div>
        {summary.alerts.map((id) => (
          <p key={id} className="font-medium text-danger">
            {alertText(h.entities[id]?.deviceClass ?? null)}: {name(id)}
          </p>
        ))}
      </div>
      <Blocks
        blocks={[
          ...kindBlocks((kind) => last(room[kind], (c) => c.entityId), room.name),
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
      {!manual && setUp("")}
    </div>
  );
}
