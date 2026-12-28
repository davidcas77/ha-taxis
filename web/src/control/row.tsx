import { Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import { intentsFor, type ControlIntent } from "../../../shared/control.ts";
import type { PanelControl } from "../../../shared/panel.ts";
import { useNow, usePanel, useStates, useStatus } from "./hooks.ts";
import { isDraftEntity, lastRan, modeText, num, stateText, temperatureText, unavailable, withRoom, words } from "./model.ts";
import { Press, Slider, Stepper, Switch } from "./parts.tsx";
import { Star } from "./star.tsx";

// One thing in the home, with the controls it can take. Anything it can't take
// a control for is shown as its state.

/** A scene, script or button: it has no state to wait for, so it says "Started". */
function Run({ label, name, disabled, run }: { label: string; name: string; disabled: boolean; run: () => Promise<boolean> }) {
  const [started, setStarted] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <Press
      aria-label={label}
      disabled={disabled}
      className="w-full !justify-start"
      onClick={() => {
        void run().then((ok) => {
          if (!ok) return;
          setStarted(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setStarted(false), 2000);
        });
      }}
    >
      <span className="min-w-0 flex-1 truncate text-left">{name}</span>
      {started && <span className="text-xs text-accent">Started</span>}
    </Press>
  );
}

export const ControlRow = memo(function ControlRow({
  control,
  room,
  roomShown,
  star,
}: {
  control: PanelControl;
  room?: string;
  roomShown?: boolean;
  star?: boolean;
}) {
  const { act, h } = usePanel();
  const { entityId: id, name, domain, deviceClass } = control;
  const state = useStates([id])(id);
  const loaded = useStatus().loaded;
  const now = useNow();
  const full = room ? withRoom(room, name) : name;
  // In a list from the whole home, the room goes in front of the name.
  const title = room && roomShown ? `${room}: ${name}` : name;
  const off = unavailable(state);
  const disabled = !loaded || off;
  const a = state?.a ?? {};
  const s = state?.s ?? "";
  const intents = new Set<ControlIntent>(state && !off ? intentsFor({ domain, supportedFeatures: a.supported_features, attributes: a }) : []);
  const can = (intent: ControlIntent) => intents.has(intent);
  const send = (intent: ControlIntent, value?: number | string) => act(intent, [id], value, room);

  if (domain === "scene" || domain === "script" || domain === "input_button")
    return (
      <li className={`flex min-w-0 items-center gap-1 ${off && loaded ? "opacity-60" : ""}`}>
        <div className="min-w-0 flex-1">
          <Run
            label={full}
            name={off && loaded ? `${title} (unavailable)` : title}
            disabled={disabled}
            run={() => send(domain === "input_button" ? "press" : "run")}
          />
        </div>
        {star && <Star entityId={id} name={full} />}
      </li>
    );

  const brightness = num(a.brightness);
  const kelvin = num(a.color_temp_kelvin);
  const percent = num(a.percentage);
  const position = num(a.current_position);
  const volume = num(a.volume_level);
  const current = num(a.current_temperature);
  const target = num(a.temperature);
  const playing = typeof a.media_title === "string" ? a.media_title : null;
  const mediaOn = !off && s !== "off" && s !== "standby";

  let summary = !loaded ? "Loading" : domain === "automation" && !off ? lastRan(state, now) : stateText(domain, deviceClass, state);
  if (!off && domain === "climate") summary = typeof a.hvac_action === "string" ? words(a.hvac_action) : modeText(s);
  if (!off && domain === "media_player" && playing) summary = `${words(s)}: ${playing}${typeof a.media_artist === "string" ? `, ${a.media_artist}` : ""}`;

  // Made from a description: switched on only through Changes, so Off is all it gets here.
  const draft = isDraftEntity(h, id);
  const hasSwitch = !draft && ["light", "switch", "input_boolean", "humidifier", "fan", "automation", "media_player"].includes(domain);
  return (
    <li className={`flex min-w-0 flex-col gap-1 rounded-xl border border-line bg-surface p-3 ${off && loaded ? "opacity-60" : ""}`}>
      <div className="flex min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{title}</p>
          <p className="truncate text-[13px] text-muted tabular-nums">{summary}</p>
        </div>
        {star && <Star entityId={id} name={full} />}
        {hasSwitch && (domain !== "media_player" || can("on") || can("off")) && (
          <Switch
            label={full}
            checked={domain === "media_player" ? mediaOn : s === "on"}
            disabled={disabled || !(can("on") || can("off"))}
            onToggle={() => void send((domain === "media_player" ? mediaOn : s === "on") ? "off" : "on")}
          />
        )}
        {draft && (
          <Press aria-label={`Switch off ${full}`} disabled={!loaded} onClick={() => void send("off")}>
            Off
          </Press>
        )}
        {(domain === "lock" || domain === "valve") && !off && (
          <Press
            aria-label={`${domain === "lock" ? (s === "locked" ? "Unlock" : "Lock") : s === "open" ? "Close" : "Open"} ${full}`}
            disabled={disabled}
            onClick={() => void send(domain === "lock" ? (s === "locked" ? "unlock" : "lock") : s === "open" ? "close" : "open")}
          >
            {domain === "lock" ? (s === "locked" ? "Unlock" : "Lock") : s === "open" ? "Close" : "Open"}
          </Press>
        )}
      </div>

      {can("brightness") && (
        <Slider
          label={`${full} brightness`}
          min={1}
          empty={s !== "on"}
          value={s !== "on" ? 1 : brightness === null ? 100 : Math.max(1, Math.round(brightness / 2.55))}
          valueText={(v) => `${v} percent`}
          onSet={(v) => send("brightness", v)}
        />
      )}
      {can("kelvin") && (
        <label className="flex items-center gap-2 text-xs text-muted">
          Warm
          <Slider
            label={`${full} warm to cool`}
            min={num(a.min_color_temp_kelvin) ?? 2000}
            max={num(a.max_color_temp_kelvin) ?? 6500}
            step={50}
            value={kelvin ?? num(a.min_color_temp_kelvin) ?? 2000}
            valueText={(v) => `${v} kelvin`}
            onSet={(v) => send("kelvin", v)}
          />
          Cool
        </label>
      )}
      {can("percentage") && (
        <Slider
          label={`${full} speed`}
          value={s === "on" ? (percent ?? 0) : 0}
          step={num(a.percentage_step) ?? 1}
          valueText={(v) => `${Math.round(v)} percent`}
          onSet={(v) => send("percentage", Math.round(v))}
        />
      )}

      {domain === "climate" && !off && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-3xl font-semibold tabular-nums">
              {current !== null && <span className="sr-only">Now </span>}
              {current === null ? "" : temperatureText(current)}
            </p>
            {can("temperature") && target !== null && (
              <Stepper
                label={`${full} target`}
                value={target}
                step={num(a.target_temp_step) ?? 0.5}
                min={num(a.min_temp) ?? 7}
                max={num(a.max_temp) ?? 35}
                disabled={disabled}
                format={temperatureText}
                onSet={(v) => void send("temperature", v)}
              />
            )}
          </div>
          {can("mode") && (
            <div role="group" aria-label={`${full} mode`} className="flex flex-wrap gap-1.5">
              {(a.hvac_modes as string[]).map((mode) => (
                <Press key={mode} aria-pressed={s === mode} pressed={s === mode} disabled={disabled} onClick={() => void send("mode", mode)}>
                  {modeText(mode)}
                </Press>
              ))}
            </div>
          )}
        </>
      )}

      {domain === "cover" && !off && (
        <>
          <div className="flex flex-wrap gap-1.5">
            {(["open", "stop", "close"] as const).filter(can).map((intent) => (
              <Press key={intent} aria-label={`${words(intent)} ${full}`} disabled={disabled} onClick={() => void send(intent)}>
                {words(intent)}
              </Press>
            ))}
          </div>
          {can("position") && (
            <Slider
              label={`${full} position`}
              value={position ?? (s === "closed" ? 0 : 100)}
              valueText={(v) => `${v} percent open`}
              onRelease
              onSet={(v) => send("position", v)}
            />
          )}
        </>
      )}

      {domain === "media_player" && !off && (
        <>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["previous", "Previous", SkipBack],
                ["play_pause", s === "playing" ? "Pause" : "Play", s === "playing" ? Pause : Play],
                ["next", "Next", SkipForward],
              ] as const
            )
              .filter(([intent]) => can(intent))
              .map(([intent, label, Icon]) => (
                <Press key={intent} aria-label={`${label} ${full}`} title={label} disabled={disabled} onClick={() => void send(intent)}>
                  <Icon className="size-4" aria-hidden />
                </Press>
              ))}
          </div>
          {can("volume") && volume !== null && (
            <label className="flex items-center gap-2 text-xs text-muted">
              Volume
              <Slider label={`${full} volume`} value={Math.round(volume * 100)} valueText={(v) => `${v} percent`} onSet={(v) => send("volume", v)} />
            </label>
          )}
        </>
      )}

      {domain === "vacuum" && !off && (
        <div className="flex flex-wrap gap-1.5">
          {(["start", "pause", "dock"] as const).filter(can).map((intent) => (
            <Press key={intent} aria-label={`${words(intent)} ${full}`} disabled={disabled} onClick={() => void send(intent)}>
              {words(intent)}
            </Press>
          ))}
        </div>
      )}
    </li>
  );
});

/** A sensor, a person, an alarm: shown, never controlled. */
export function ReadingRow({ entityId, name }: { entityId: string; name: string }) {
  const { h } = usePanel();
  const state = useStates([entityId])(entityId);
  const loaded = useStatus().loaded;
  const e = h.entities[entityId];
  return (
    <li
      className={`flex min-h-11 min-w-0 items-center gap-2 rounded-xl border border-line bg-surface px-3 ${loaded && unavailable(state) ? "opacity-60" : ""}`}
    >
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="text-muted tabular-nums">{loaded ? stateText(e?.domain ?? "", e?.deviceClass ?? null, state) : "Loading"}</span>
    </li>
  );
}
