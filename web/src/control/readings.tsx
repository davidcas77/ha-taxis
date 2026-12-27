import type { RoomSummary } from "../../../shared/panel.ts";
import { temperatureText } from "./model.ts";

/** Temperature and humidity, as a room shows them beside its name. */
export function Readings({ summary }: { summary: RoomSummary }) {
  return (
    <p className="shrink-0 text-muted tabular-nums">
      {summary.temperature !== null && (
        <span>
          <span className="sr-only">Temperature </span>
          {temperatureText(summary.temperature)}
        </span>
      )}
      {summary.humidity !== null && <span className="ml-2">{Math.round(summary.humidity)}%</span>}
    </p>
  );
}
