import { useEffect, useMemo, useRef, useState, type Ref } from "react";
import type { FloorPlan, Point } from "../../shared/floor-plan.ts";
import { MAX_ROOM_WALKTHROUGH_CHANNELS, ROOM_WALKTHROUGH_MINUTES, type RoomWalkthroughResponse } from "../../shared/room-walkthrough.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import { floorViewBox } from "./floor-plan-geometry.ts";
import { inspectWalkthroughRoom, WALKTHROUGH_LABELS, type WalkthroughDevice } from "./floor-plan-room-walkthrough-data.ts";
import type { PlanReading, RoomOpportunity } from "./floor-plan-opportunities.ts";
import { timeAgo } from "./time.ts";
import { Button, inputClass } from "./ui.tsx";

type Observed = Extract<Extract<RoomWalkthroughResponse, { ok: true }>["observation"], { kind: "observed" }>;
type Observation = Observed["channels"][number];

const dateFormat = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZoneName: "short",
});
const clockFormat = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const eventFormat = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  fractionalSecondDigits: 3,
  hourCycle: "h23",
});

function RecordedTime({ at, event = false }: { at: string; event?: boolean }) {
  return (
    <time dateTime={at} title={at}>
      {(event ? eventFormat : clockFormat).format(new Date(at))}
    </time>
  );
}

const stateLabel = (state: number | "on" | "off") => (typeof state === "number" ? `${state} lx` : state);

function ChannelHistory({ observation }: { observation: Observation }) {
  const { status, totalChanges, knownMs, hasGaps, currentUnavailable } = observation;
  const outcome =
    status === "changed"
      ? "Changed"
      : status === "no-reliable-history"
        ? "No reliable history"
        : hasGaps
          ? "No change in available history"
          : "Steady in recorded history";
  const coverage = Math.floor((100 * knownMs) / (ROOM_WALKTHROUGH_MINUTES * 60_000));
  return (
    <div className="grid gap-0.5">
      <p className="font-medium">
        {outcome}
        {status === "changed" && ` · ${totalChanges} recorded ${totalChanges === 1 ? "change" : "changes"}`}
      </p>
      {hasGaps && (
        <p className="text-warn">Recorder coverage has gaps{coverage > 0 && coverage < 100 ? ` · About ${coverage}% of the window recorded` : ""}.</p>
      )}
      {currentUnavailable && <p className="text-warn">Current Home Assistant state unavailable.</p>}
    </div>
  );
}

const comparableTime = (at: string) => at.replace(/(?:\.(\d+))?Z$/, (_, fraction: string | undefined) => `.${(fraction ?? "").padEnd(6, "0")}Z`);

function WalkthroughResults({ h, result }: { h: Hierarchy; result: Extract<RoomWalkthroughResponse, { ok: true }> }) {
  const { from, until, observation } = result;
  const date = (at: string) => dateFormat.format(new Date(at));
  const windowDate = date(from);
  const lastDate = date(until);
  const channels = observation.kind === "observed" ? observation.channels : [];
  const timeline = channels
    .flatMap(({ entityId, changes }) => changes.map((change) => ({ ...change, entityId, order: comparableTime(change.at) })))
    .sort((a, b) => a.order.localeCompare(b.order));
  return (
    <section aria-label="Recorder results" className="grid min-w-0 gap-2 rounded-md border border-line p-2">
      <div role="status" className="grid gap-1 text-muted">
        <p>
          Recorder window {windowDate} · <RecordedTime at={from} /> to {lastDate !== windowDate && `${lastDate} · `}
          <RecordedTime at={until} />
        </p>
        {observation.kind === "history-unavailable" && <p>Recorder history is unavailable. Try again after checking Recorder in Home Assistant.</p>}
        {observation.kind === "history-limited" && <p>Recorder returned too many entries for this check. Try fewer channels.</p>}
        {observation.kind === "observed" && <p>Compare these readings with what you did in the room before confirming a device or moving a pin.</p>}
      </div>
      {channels.length > 0 && (
        <ul aria-label="Checked channels" className="divide-y divide-line">
          {channels.map((channel) => (
            <li key={channel.entityId} className="grid gap-0.5 py-1.5 wrap-anywhere">
              <span className="font-semibold">{h.entities[channel.entityId]?.name ?? channel.entityId}</span>
              <code className="text-muted">{channel.entityId}</code>
              <ChannelHistory observation={channel} />
            </li>
          ))}
        </ul>
      )}
      {timeline.length > 0 && (
        <div className="grid gap-1.5 border-t border-line pt-2">
          <p className="font-semibold">Recent changes by time</p>
          <p className="text-muted">Up to three recent changes per channel, earliest shown first.</p>
          <ol aria-label="Recent recorded changes" className="grid gap-1.5">
            {timeline.map(({ at, from, to, entityId }) => (
              <li key={`${entityId}:${at}`} className="flex min-w-0 flex-wrap gap-x-2 wrap-anywhere">
                <span className="text-muted">
                  <RecordedTime at={at} event />
                </span>
                <span title={entityId}>{h.entities[entityId]?.name ?? entityId}</span>
                <span className="font-medium">
                  {stateLabel(from)} → {stateLabel(to)}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

function PlacementDetails({ device }: { device: WalkthroughDevice }) {
  const { placements, issues } = device;
  if (!placements.length) return <p className="text-muted">Find the device in the room and place its pin in NeonPlan.</p>;
  return (
    <>
      {issues.length > 0 && <p className="text-warn wrap-anywhere">{issues.join(" · ")}. Compare the drawing and the physical position.</p>}
      {placements.length === 1 ? (
        <p className="text-muted wrap-anywhere">
          {placements[0].label} · {placements[0].rooms.map(({ name }) => name).join(" / ") || placements[0].floor.name}
        </p>
      ) : (
        <details>
          <summary className="cursor-pointer rounded text-accent">View {placements.length} drawing links for this channel</summary>
          <ul className="mt-1 grid gap-1 text-muted">
            {placements.map(({ key, label, floor, rooms }) => (
              <li key={key} className="wrap-anywhere">
                {label} · {floor.name}
                {rooms.length > 0 && ` / ${rooms.map(({ name }) => name).join(" / ")}`}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

type WalkthroughInputs = { h: Hierarchy; plan: FloorPlan; reading: PlanReading; item: RoomOpportunity; blocked: string | null };

function FixtureLocator({ points, fixtures }: { points: readonly Point[]; fixtures: { key: string; label: string; point: Point }[] }) {
  const [picked, setPicked] = useState(0);
  const index = Math.min(picked, fixtures.length - 1);
  const fixture = fixtures[index];
  const [, , width, height] = floorViewBox(points, 0);
  const size = Math.max(width, height);
  const box = floorViewBox(points, size * 0.09);
  const radius = size * 0.04;
  return (
    <figure className="grid min-w-0 gap-2 rounded-md border border-line p-2">
      <label className="grid min-w-0 gap-1 font-medium">
        Locate an unlinked fixture ({fixtures.length})
        <select value={index} onChange={(event) => setPicked(Number(event.target.value))} className={`${inputClass} min-w-0`}>
          {fixtures.map(({ key, label }, number) => (
            <option key={key} value={number}>
              {number + 1} · {label}
            </option>
          ))}
        </select>
      </label>
      <svg
        role="img"
        aria-label={`Drawn room with fixture ${index + 1}, ${fixture.label}, highlighted`}
        viewBox={box.join(" ")}
        className="max-h-44 min-h-28 w-full rounded-md bg-bg"
      >
        <polygon points={points.map((point) => point.join(",")).join(" ")} className="fill-sunken stroke-line" strokeWidth={size * 0.01} />
        {fixtures.map(({ key, point: [x, y] }) => (
          <circle key={key} cx={x} cy={y} r={radius * 0.4} className="fill-muted" />
        ))}
        <circle cx={fixture.point[0]} cy={fixture.point[1]} r={radius} className="fill-accent" />
        <text
          x={fixture.point[0]}
          y={fixture.point[1]}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={radius}
          className="fill-[var(--on-accent)] font-semibold"
        >
          {index + 1}
        </text>
      </svg>
      <figcaption className="text-muted">The highlighted pin marks a drawn fixture with no entity link. Check which light channel controls it.</figcaption>
    </figure>
  );
}

function WalkthroughBody({ h, plan, reading, item, blocked }: WalkthroughInputs) {
  const data = useMemo(() => inspectWalkthroughRoom(h, plan, reading, item), [h, plan, reading, item]);
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [readingHistory, setReadingHistory] = useState(false);
  const [result, setResult] = useState<RoomWalkthroughResponse | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const atLimit = selected.length >= MAX_ROOM_WALKTHROUGH_CHANNELS;
  const query = filter.trim().toLocaleLowerCase();
  const channels = query
    ? data.channels.filter(({ entity, kind }) => `${entity.name} ${entity.entityId} ${WALKTHROUGH_LABELS[kind]}`.toLocaleLowerCase().includes(query))
    : data.channels;
  const fixtures = data.issues.flatMap(({ key, label, fixturePoint }) => (fixturePoint ? [{ key, label, point: fixturePoint }] : []));
  const otherIssues = data.issues.filter(({ fixturePoint }) => !fixturePoint);

  const choose = (id: string, checked: boolean) => {
    request.current?.abort();
    request.current = null;
    setReadingHistory(false);
    setResult(null);
    setSelected((previous) => (checked ? [...previous, id] : previous.filter((entry) => entry !== id)));
  };

  const read = async () => {
    if (!item.area || blocked || request.current || selected.length === 0 || selected.length > MAX_ROOM_WALKTHROUGH_CHANNELS) return;
    if (!selected.every((id) => data.channels.some(({ eligible, entity }) => eligible && entity.entityId === id))) return;
    const active = new AbortController();
    request.current = active;
    setResult(null);
    setReadingHistory(true);
    const response = await api.roomWalkthroughHistory(item.area.id, selected, active.signal);
    if (active.signal.aborted) return;
    request.current = null;
    setReadingHistory(false);
    setResult(response);
  };

  return (
    <div className="mt-2 grid min-w-0 gap-3 text-xs">
      <ol className="list-decimal space-y-1 pl-4 text-muted">
        <li>Walk past one sensor, open one contact, or use one light’s usual control at a time. Note where it is.</li>
        <li>Select the matching entities below. Give Recorder about five seconds, then read the last {ROOM_WALKTHROUGH_MINUTES} minutes to compare times.</li>
        <li>In NeonPlan, use Devices → Place to position the pin for each confirmed entity. Taxis only reads.</li>
      </ol>
      {!data.hasPlanLinks ? (
        <p className="text-warn">This export has no Home Assistant links. To keep links, use Backup → Export in NeonPlan. Shared templates can omit them.</p>
      ) : !data.hasRoomEntityLinks ? (
        <p className="text-muted">This drawing room has no entity links. Check each position while you walk through the room.</p>
      ) : null}
      {!item.area && <p className="text-warn">Connect this plan room to one verified Home Assistant area to read Recorder history.</p>}
      {blocked && <p className="text-warn">{blocked}</p>}
      {data.issues.length > 0 && (
        <details className="min-w-0 rounded-md border border-line p-2">
          <summary className="cursor-pointer rounded font-medium">Drawing links to check ({data.issues.length})</summary>
          <div className="mt-2 grid gap-2">
            {fixtures.length > 0 && <FixtureLocator points={item.room.points} fixtures={fixtures} />}
            {otherIssues.length > 0 && (
              <ul className="grid gap-2">
                {otherIssues.map(({ key, label, detail, entityId }) => (
                  <li key={key} className="grid gap-0.5 border-l border-line pl-2 wrap-anywhere">
                    <span className="font-medium">{label}</span>
                    {entityId && entityId !== label && <code className="text-muted">{entityId}</code>}
                    <span className="text-muted">{detail}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </details>
      )}
      {data.channels.length > 0 ? (
        <fieldset className="grid min-w-0 gap-2" aria-label="Room channels">
          {data.channels.some(({ eligible }) => eligible) && (
            <div className="flex flex-wrap items-center gap-2">
              <Button tone="primary" disabled={Boolean(blocked) || !selected.length || readingHistory} onClick={() => void read()}>
                Read last {ROOM_WALKTHROUGH_MINUTES} minutes
              </Button>
              <span className="text-muted" role="status">
                {selected.length} of {MAX_ROOM_WALKTHROUGH_CHANNELS} selected
              </span>
            </div>
          )}
          {readingHistory && (
            <p role="status" className="text-muted">
              Reading Recorder history…
            </p>
          )}
          {result?.ok === false && (
            <p role="alert" className="text-danger">
              {result.error}
            </p>
          )}
          {result?.ok && <WalkthroughResults h={h} result={result} />}
          {data.channels.length > MAX_ROOM_WALKTHROUGH_CHANNELS && (
            <label className="grid min-w-0 gap-1 text-muted">
              Find a channel by name, ID, or type
              <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} className={inputClass} />
            </label>
          )}
          {channels.length === 0 && <p className="text-muted">No channels match this search.</p>}
          <ul className="grid min-w-0 gap-2">
            {channels.map((device) => {
              const { entity, kind, status, eligible, placements } = device;
              const checked = selected.includes(entity.entityId);
              const Name = eligible ? "label" : "div";
              const last = entity.lastReported ?? entity.lastChanged;
              return (
                <li key={entity.entityId} className="grid min-w-0 gap-1 rounded-md border border-line px-2 py-1.5">
                  <Name className="flex min-w-0 items-start gap-2 rounded">
                    {eligible && (
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={Boolean(blocked) || (atLimit && !checked)}
                        onChange={(event) => choose(entity.entityId, event.target.checked)}
                        className="mt-0.5 shrink-0"
                      />
                    )}
                    <span className="grid min-w-0 gap-0.5 wrap-anywhere">
                      <span className="font-semibold">{entity.name}</span>
                      <code className="text-muted">{entity.entityId}</code>
                    </span>
                  </Name>
                  <p className="text-muted">
                    {WALKTHROUGH_LABELS[kind]} · <span className={status === "Check placement" ? "text-warn" : "text-fg"}>{status}</span>
                    {kind === "light" && placements.length > 1 && ` · ${placements.length} drawn positions on one channel`}
                    {!eligible && item.area && entity.areaId && ` · History in ${h.areas[entity.areaId]?.name ?? entity.areaId}`}
                  </p>
                  {entity.state && (
                    <p className="text-muted wrap-anywhere">
                      HA inventory · {entity.state}
                      {entity.unit ? ` ${entity.unit}` : ""}
                      {last && (
                        <>
                          {" "}
                          ·{" "}
                          <time dateTime={last} title={last}>
                            {entity.lastReported ? "reported" : "changed"} {timeAgo(last)}
                          </time>
                        </>
                      )}
                    </p>
                  )}
                  <PlacementDetails device={device} />
                </li>
              );
            })}
          </ul>
        </fieldset>
      ) : (
        <p className="text-muted">This room has no eligible individual sensor or light channels in the current inventory.</p>
      )}
    </div>
  );
}

export function RoomDeviceWalkthrough({ sectionRef, scope, ...inputs }: WalkthroughInputs & { sectionRef: Ref<HTMLDetailsElement>; scope: string }) {
  const [visited, setVisited] = useState(false);
  return (
    <section aria-label="Room device check" className="min-w-0">
      <details
        ref={sectionRef}
        className="min-w-0 scroll-mt-3 rounded-lg border border-line bg-surface p-3"
        onToggle={(event) => {
          if (event.currentTarget.open) setVisited(true);
        }}
      >
        <summary className="cursor-pointer rounded text-sm font-semibold">Check room devices</summary>
        {visited && <WalkthroughBody key={scope} {...inputs} />}
      </details>
    </section>
  );
}
