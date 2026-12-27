import type { LiveStates } from "../../../shared/live.ts";
import type { PanelRoom, RoomSummary } from "../../../shared/panel.ts";
import { usePanel } from "./hooks.ts";
import { timeLeft, unavailable } from "./model.ts";

const LINES = { automatic: "Automatic", paused: "Paused", "by-hand": "By hand", "your-own": "Your own", manual: "Manual" };

/** Who is in charge of the room. */
export const automationText = (summary: RoomSummary, now: number) =>
  LINES[summary.automation] + (summary.automation === "by-hand" ? timeLeft(summary.overrideEndsAt, now) : "");

/** Pause or Resume, when the room has the switch. One button, so focus stays put. */
export function PauseButton({ room, summary, states }: { room: PanelRoom; summary: RoomSummary; states: LiveStates }) {
  const { act } = usePanel();
  const paused = summary.automation === "paused";
  const pause = room.pause && !unavailable(states[room.pause]) ? room.pause : null;
  if (!pause) return null;
  return (
    // 44 px to the finger, one line of text to the layout.
    <button
      type="button"
      aria-label={`${paused ? "Resume" : "Pause"} ${room.name} automation`}
      onClick={() => void act(paused ? "off" : "on", [pause], undefined, room.name)}
      className="relative z-10 -my-3 inline-flex h-11 min-w-11 shrink-0 items-center justify-end rounded-lg px-1 text-[13px] font-medium text-accent hover:underline"
    >
      {paused ? "Resume" : "Pause"}
    </button>
  );
}
