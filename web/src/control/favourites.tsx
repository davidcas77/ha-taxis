import { ArrowDown, ArrowUp, X } from "lucide-react";
import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { ControlIntent } from "../../../shared/control.ts";
import type { Panel, PanelControl, PanelRoom } from "../../../shared/panel.ts";
import { useStoredFlag } from "../storage.ts";
import { moveFavourite, removeFavourite } from "./favourites-store.ts";
import { favourites, usePanel, useStates, useStatus } from "./hooks.ts";
import { allControls, dimmable, dotted, isDraftEntity, lampStrength, num, stateText, temperatureText, unavailable, withRoom } from "./model.ts";

const TOGGLES = new Set(["light", "switch", "input_boolean", "fan", "humidifier", "automation"]);
const RUNS = new Set(["scene", "script", "input_button"]);

/** What one press on a tile does. */
function action(domain: string, state: string): [ControlIntent, string] | null {
  if (TOGGLES.has(domain)) return state === "on" ? ["off", ""] : ["on", ""];
  if (domain === "scene" || domain === "script") return ["run", ""];
  if (domain === "input_button") return ["press", ""];
  if (domain === "media_player") return ["play_pause", state === "playing" ? "Pause" : "Play"];
  if (domain === "cover") return state === "closed" ? ["open", "Open"] : ["close", "Close"];
  if (domain === "valve") return state === "open" ? ["close", "Close"] : ["open", "Open"];
  if (domain === "lock") return state === "locked" ? ["unlock", "Unlock"] : ["lock", "Lock"];
  if (domain === "vacuum") return state === "docked" ? ["start", "Start"] : ["dock", "Dock"];
  return null;
}

const tileClass = "panel-card flex min-h-14 w-full min-w-0 items-center gap-2 rounded-xl border border-line px-3 py-1.5 text-left";

export const Tile = memo(function Tile({ control, room }: { control: PanelControl; room?: PanelRoom }) {
  const { act, h } = usePanel();
  const { entityId: id, domain, deviceClass, name } = control;
  const state = useStates([id])(id);
  const loaded = useStatus().loaded;
  const [started, setStarted] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const off = unavailable(state);
  const full = room ? withRoom(room.name, name) : name;
  const lit = domain === "light" && state?.s === "on";
  const strength = lampStrength(lit ? 1 : 0, dimmable(state) && num(state?.a.brightness) !== null ? Math.round(num(state!.a.brightness)! / 2.55) : 100);
  // A draft is switched on only through Changes: its tile has nothing to press until it is on.
  const todo = isDraftEntity(h, id) && state?.s !== "on" ? null : action(domain, state?.s ?? "");
  const current = num(state?.a.current_temperature);
  const said = !loaded
    ? "Loading"
    : off
      ? "Unavailable"
      : started
        ? "Started"
        : RUNS.has(domain)
          ? null
          : domain === "climate" && current !== null
            ? temperatureText(current)
            : stateText(domain, deviceClass, state);
  const body = (
    <>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">{name}</span>
        <span className="truncate text-[13px] text-muted tabular-nums">{dotted(room?.name, said)}</span>
      </span>
      {/* What a press does, apart from how things are. */}
      {!off && todo?.[1] && <span className="shrink-0 text-[13px] font-medium text-accent">{todo[1]}</span>}
    </>
  );
  const style = { backgroundColor: strength ? `color-mix(in srgb, var(--lamp) ${strength}%, var(--surface))` : "var(--surface)" };
  const className = `${tileClass} ${lit ? "panel-lit" : ""} ${loaded && off ? "opacity-60" : ""}`;

  // A thermostat is set in its room.
  if (!todo)
    return (
      <a href={room ? `#control/${encodeURIComponent(room.areaId)}` : "#control"} className={className} style={style}>
        {body}
      </a>
    );
  return (
    <button
      type="button"
      aria-pressed={TOGGLES.has(domain) ? state?.s === "on" : undefined}
      aria-label={dotted(todo[1] ? `${todo[1]} ${full}` : full, started && "Started")}
      disabled={!loaded || off}
      className={`${className} disabled:cursor-not-allowed`}
      style={style}
      onClick={() =>
        void act(todo[0], [id], undefined, room?.name).then((ok) => {
          if (!ok || !RUNS.has(domain)) return;
          setStarted(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setStarted(false), 2000);
        })
      }
    >
      {body}
    </button>
  );
});

const tiles = "grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))]";
const small = "flex size-11 items-center justify-center rounded-lg border border-line hover:bg-sunken aria-disabled:opacity-40";

/** What was starred, the same on every phone. */
export function Favourites({ panel, stars }: { panel: Panel; stars: boolean }) {
  const list = useSyncExternalStore(favourites.view.subscribe, favourites.view.get);
  const [editing, setEditing] = useState(false);
  const [hidden, setHidden] = useStoredFlag("taxis:panel:hide-favourites-hint");
  const section = useRef<HTMLElement>(null);
  const { h } = usePanel();
  const controls = allControls(panel);
  const visible = panel.favourites.map((f) => f.entityId);

  // Once a favourite has been chosen, the hint has done its work.
  useEffect(() => {
    if (list?.length && !hidden) setHidden(true);
  }, [list, hidden, setHidden]);

  // The button that was pressed may have moved or gone: keep focus in the section.
  const focus = (selector: string) =>
    requestAnimationFrame(() => (section.current?.querySelector<HTMLElement>(selector) ?? section.current?.querySelector("button"))?.focus());

  if (!list) return null;
  const gone = list.filter((id) => !Object.hasOwn(h.entities, id));
  if (!visible.length && !gone.length) {
    const scenes = panel.rooms.some((r) => r.scenes.length) || panel.unplaced.some((c) => RUNS.has(c.domain));
    if (hidden || !scenes || !stars) return null;
    return (
      <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-muted">
        Press a star to keep something here.
        <button type="button" onClick={() => setHidden(true)} className="-my-2 min-h-11 min-w-11 font-medium text-accent hover:underline">
          Hide
        </button>
      </p>
    );
  }
  return (
    <section ref={section} aria-label="Favourites" className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-muted">Favourites</h2>
        <button
          type="button"
          aria-label={editing ? "Done editing favourites" : "Edit favourites"}
          onClick={() => setEditing(!editing)}
          className="-my-3 min-h-11 min-w-11 rounded-lg text-[13px] font-medium text-accent hover:underline"
        >
          {editing ? "Done" : "Edit"}
        </button>
      </div>
      <ul className={tiles}>
        {panel.favourites.map((favourite, i) => {
          const id = favourite.entityId;
          const { control, room } = controls.get(id) ?? { control: favourite, room: undefined };
          if (!editing)
            return (
              <li key={id} className="min-w-0">
                <Tile control={control} room={room} />
              </li>
            );
          const full = room ? withRoom(room.name, control.name) : control.name;
          const move = (by: -1 | 1) => {
            if (i + by < 0 || i + by >= visible.length) return;
            void favourites.change(moveFavourite(id, by, visible));
            focus(`[data-move="${id} ${by}"]`);
          };
          return (
            <li key={id} className="flex min-w-0 flex-col gap-1 rounded-xl border border-line bg-surface p-2">
              <span className="truncate font-medium">{control.name}</span>
              <span className="truncate text-[13px] text-muted">{room?.name ?? "Not in a room"}</span>
              <div className="flex justify-between gap-1">
                <button
                  type="button"
                  aria-label={`Move ${full} earlier`}
                  aria-disabled={i === 0}
                  data-move={`${id} -1`}
                  onClick={() => move(-1)}
                  className={small}
                >
                  <ArrowUp className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label={`Move ${full} later`}
                  aria-disabled={i === visible.length - 1}
                  data-move={`${id} 1`}
                  onClick={() => move(1)}
                  className={small}
                >
                  <ArrowDown className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${full} from favourites`}
                  onClick={() => {
                    void favourites.change(removeFavourite(id));
                    const next = visible[i + 1] ?? visible[i - 1];
                    focus(`[data-move="${next} 1"]`);
                  }}
                  className={small}
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
            </li>
          );
        })}
        {editing &&
          gone.map((id) => (
            <li key={id} className="flex min-w-0 flex-col gap-1 rounded-xl border border-line bg-surface p-2">
              <span className="truncate font-medium">{id}</span>
              <span className="text-[13px] text-muted">Not in Home Assistant any more</span>
              <button type="button" aria-label={`Remove ${id} from favourites`} onClick={() => void favourites.change(removeFavourite(id))} className={small}>
                <X className="size-4" aria-hidden />
              </button>
            </li>
          ))}
      </ul>
    </section>
  );
}
