import { useEffect, useMemo, useRef, useState } from "react";
import {
  MAX_FLOOR_PLAN_LINK_HISTORY_CHANNELS,
  type FloorPlanLinkHistoryChannel,
  type FloorPlanLinkHistoryResponse,
  type FloorPlanLinkInterruption,
  type FloorPlanLinkInterruptions,
} from "../../shared/floor-plan-link-history.ts";
import { api } from "./api.ts";
import { inspectPlanLinks, linkHistoryStatus, linkHistoryTotals, type LinkRoom, type PlanLink, type PlanLinkAudit } from "./floor-plan-link-audit-data.ts";
import type { RoomOpportunity } from "./floor-plan-opportunities.ts";
import { Button, inputClass } from "./ui.tsx";

type History = Extract<FloorPlanLinkHistoryResponse, { ok: true }>;
type View = "review" | "all" | "checked";
const PAGE_SIZE = 20;
const cap = MAX_FLOOR_PLAN_LINK_HISTORY_CHANNELS;
const localDate = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

const plural = (count: number, unit: string, units = `${unit}s`) => `${count} ${count === 1 ? unit : units}`;
const skipNote = "Skipped channels may still have history in Home Assistant.";
const manualHistory = "Open History in Home Assistant and search by entity ID.";
const noInterruptions = "No shared interruptions detected in the readable Recorder history for this batch.";
const interruptionRule =
  "A match needs at least three linked channels across at least two Home Assistant areas to go from on or off to unknown or unavailable within two minutes.";
const interruptionCoverage = "History gaps show incomplete Recorder coverage. This check uses explicit state changes.";
const manualActivity = "Check Home Assistant Activity around the timestamp for a restart or other related events.";

const interruptionTitle = (total: number) => `Shared interruptions · ${total} detected`;
const interruptionCounts = ({ channelCount, areaCount }: FloorPlanLinkInterruption) => `${plural(channelCount, "channel")} · ${plural(areaCount, "area")}`;

function interruptionLimit({ total, recent }: FloorPlanLinkInterruptions) {
  return total > recent.length ? `Showing the latest ${recent.length} of ${total} detected.` : null;
}

function interruptionActivity(at: string) {
  const timestamp = Date.parse(at);
  const startDate = new Date(timestamp - 5 * 60_000).toISOString();
  const endDate = new Date(timestamp + 10 * 60_000).toISOString();
  return `/logbook?${new URLSearchParams({ start_date: startDate, end_date: endDate })}`;
}

function SharedInterruptions({ interruptions, inIngress }: { interruptions: FloorPlanLinkInterruptions; inIngress: boolean }) {
  const { total, recent } = interruptions;
  if (!total)
    return (
      <p className="text-xs text-muted">
        {noInterruptions} {interruptionCoverage}
      </p>
    );
  const limit = interruptionLimit(interruptions);
  return (
    <details className="min-w-0 rounded-lg border border-line p-2 text-xs">
      <summary className="cursor-pointer font-medium">{interruptionTitle(total)}</summary>
      <div className="mt-2 grid gap-1 text-muted">
        <p>
          {interruptionRule} {interruptionCoverage}
        </p>
        <p>{manualActivity}</p>
        {limit && <p>{limit}</p>}
        <ul className="mt-1 divide-y divide-line border-t border-line">
          {recent.map((incident) => (
            <li key={incident.at} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2">
              <time dateTime={incident.at}>{localDate.format(new Date(incident.at))}</time>
              <span>{interruptionCounts(incident)}</span>
              {inIngress && (
                <a className="rounded font-medium text-accent hover:underline" href={interruptionActivity(incident.at)} target="_top">
                  Open in Home Assistant Activity
                </a>
              )}
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}

function linkCounts({ eligible, linkedChannels, links }: PlanLinkAudit) {
  return [
    `${plural(linkedChannels, "unique linked channel")} · ${eligible.length} eligible for Recorder · ${linkedChannels - eligible.length} skipped.`,
    `Area only · ${plural(links.length - linkedChannels, "eligible channel")} assigned in Home Assistant without a drawing link.`,
  ];
}

function unlocatedNote({ lights, openings }: PlanLinkAudit["unlocated"]) {
  const counts = [
    lights > 0 ? plural(lights, "unlinked light position") : "",
    openings > 0 ? `${plural(openings, "opening")} without contact or tilt` : "",
  ].filter(Boolean);
  return counts.length ? `No clear plan room for ${counts.join(" and ")}.` : "";
}

function overview({ light, opening, motion, presence, roomLinks, rooms, distinctAreas }: PlanLinkAudit) {
  return [
    `${plural(light.positions, "light position")} · ${light.linked} linked · ${plural(light.distinct, "distinct ID")} · ${light.positions - light.linked} unlinked`,
    `${plural(opening.positions, "opening")} · ${opening.linked} with contact or tilt · ${plural(opening.distinct, "distinct ID")} · ${opening.positions - opening.linked} without contact or tilt`,
    `${plural(motion.positions, "motion pin")} · ${plural(motion.distinct, "motion ID")} · ${plural(presence.positions, "presence pin")} · ${plural(presence.distinct, "presence ID")}`,
    `${roomLinks} of ${rooms.length} rooms with area IDs · ${plural(distinctAreas, "distinct area ID")}`,
  ];
}

function roomNotes(room: LinkRoom) {
  return [
    room.opportunity.areaIssue,
    room.unlinkedLights ? plural(room.unlinkedLights, "unlinked light position") : null,
    room.unlinkedOpenings ? `${plural(room.unlinkedOpenings, "opening")} without contact or tilt` : null,
    room.reviewChannels ? `${plural(room.reviewChannels, "channel")} to review` : null,
  ].filter((note) => note !== null);
}

function historyTotals(evidence: History, links: ReadonlyMap<string, PlanLink>) {
  const totals = linkHistoryTotals(evidence.channels, links);
  return [
    `${evidence.channels.length} checked`,
    `${totals.changed} with changes`,
    `${totals.steady} with no recorded changes`,
    `${totals["no-data"]} without evidence`,
    totals.gaps ? `${totals.gaps} with history gaps` : null,
    totals.unreadable ? `${totals.unreadable} unreadable` : null,
    totals.ineligible ? `${totals.ineligible} no longer eligible` : null,
    totals.moved ? `${totals.moved} with changed area or role` : null,
  ].filter((note) => note !== null);
}

function historyNotes(link: PlanLink, row?: FloorPlanLinkHistoryChannel) {
  const status = linkHistoryStatus(link, row);
  if (!row || !status) return link.positions ? [link.kind ? "Recorder not checked" : "Skipped by this Recorder check"] : [];
  const comparable = row.kind === link.kind && row.areaId === link.areaId;
  const hasAvailableHistory = comparable && (row.status === "changed" || row.status === "steady");
  return [status, hasAvailableHistory && row.hasGaps ? "History has gaps" : null, comparable && row.currentUnavailable ? "Unavailable at read" : null];
}

function downloadReport(audit: PlanLinkAudit, revision: string | null, evidence: History | null, byId: ReadonlyMap<string, PlanLink>) {
  const observed = new Map(evidence?.channels.map((row) => [row.entityId, row]));
  const lines = ["Floor plan link check", revision ? `Drawing revision ${revision}` : "", ...overview(audit), ...linkCounts(audit)];
  if (evidence) {
    const { interruptions } = evidence;
    lines.push("", `Recorder window ${evidence.from} to ${evidence.until}`, ...historyTotals(evidence, byId));
    lines.push("", interruptions.total ? interruptionTitle(interruptions.total) : noInterruptions, interruptionCoverage);
    if (interruptions.total) {
      lines.push(interruptionRule, manualActivity);
      const limit = interruptionLimit(interruptions);
      if (limit) lines.push(limit);
      lines.push(...interruptions.recent.map((incident) => `${incident.at} · ${interruptionCounts(incident)}`));
    }
    lines.push("");
  } else lines.push("", "Recorder not checked");
  if (audit.linkedChannels > audit.eligible.length) lines.push(skipNote);
  if (audit.links.some(({ canOpenHistory }) => canOpenHistory)) lines.push(manualHistory);
  lines.push("History describes recorded states. Confirm physical placement and what each circuit controls in the room.", "", "Rooms");
  for (const room of audit.rooms) lines.push([room.label, ...roomNotes(room)].join(" · "));
  const unlocated = unlocatedNote(audit.unlocated);
  if (unlocated) lines.push(unlocated);
  lines.push("", "Channels");
  for (const link of audit.links) {
    const rooms = link.roomKeys.map((key) => audit.roomsByKey.get(key)?.label).filter(Boolean);
    lines.push(
      [
        link.id,
        link.name,
        link.role,
        rooms.join(", ") || "No clear plan room",
        `HA area ${link.areaLabel}`,
        ...link.issues,
        ...historyNotes(link, observed.get(link.id)),
      ]
        .filter(Boolean)
        .join(" · "),
    );
  }
  const href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = "floor-plan-link-check.txt";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export function FloorPlanLinkAudit({
  audit,
  revision,
  scope,
  blocked,
  checkDevices,
}: {
  audit: ReturnType<typeof inspectPlanLinks>;
  revision: string | null;
  scope: string;
  blocked: string | null;
  checkDevices: (room: RoomOpportunity) => void;
}) {
  return (
    <section aria-label="Plan link check" className="min-w-0 rounded-lg border border-line p-3">
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted" aria-label="Drawing totals">
        {overview(audit).map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
      {audit.noHALinks && (
        <p className="mt-2 text-xs text-warn">
          This plan has no Home Assistant links. In NeonPlan, use Backup → Export to keep links. Share as template removes them.
        </p>
      )}
      <details className="mt-2 border-t border-line pt-2">
        <summary className="w-fit cursor-pointer text-sm font-medium">Check plan links</summary>
        <CheckPlanLinks key={scope} audit={audit} revision={revision} blocked={blocked} checkDevices={checkDevices} />
      </details>
    </section>
  );
}

function CheckPlanLinks({
  audit,
  revision,
  blocked,
  checkDevices,
}: {
  audit: PlanLinkAudit;
  revision: string | null;
  blocked: string | null;
  checkDevices: (room: RoomOpportunity) => void;
}) {
  const [batch, setBatch] = useState(0);
  const [room, setRoom] = useState("");
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>("review");
  const [page, setPage] = useState(0);
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const batchCount = Math.ceil(audit.eligible.length / cap);
  const channels = audit.eligible.slice(batch * cap, (batch + 1) * cap);
  const byId = useMemo(() => new Map(audit.links.map((link) => [link.id, link])), [audit.links]);
  const observed = useMemo(() => new Map(history?.channels.map((row) => [row.entityId, row])), [history]);

  const read = async () => {
    if (blocked || !channels.length || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setHistory(null);
    setError(null);
    const response = await api.floorPlanLinkHistory(channels, controller.signal);
    if (controller.signal.aborted) return;
    pending.current = null;
    setLoading(false);
    if (response.ok) {
      setHistory(response);
      setPage(0);
    } else setError(response.error);
  };

  const selectBatch = (value: number) => {
    pending.current?.abort();
    pending.current = null;
    setLoading(false);
    setHistory(null);
    setError(null);
    setPage(0);
    setBatch(value);
  };

  const match = query.trim().toLowerCase();
  const filtered = audit.links.filter((link) => {
    const row = observed.get(link.id);
    const reviewHistory = row && (row.status !== "changed" || row.hasGaps || row.currentUnavailable || row.areaId !== link.areaId || row.kind !== link.kind);
    return (
      (!room || (room === "unlocated" ? !link.ownerKey : link.roomKeys.includes(room))) &&
      (view === "all" || (view === "checked" ? row : link.issues.length || reviewHistory)) &&
      (!match ||
        [link.id, link.name, link.role, link.areaLabel, ...link.uses, ...link.issues, ...historyNotes(link, row)].some((text) =>
          text?.toLowerCase().includes(match),
        ))
    );
  });
  const selected = audit.roomsByKey.get(room);
  const grouped = new Map<string, PlanLink[]>();
  for (const link of filtered) {
    const key = selected?.key ?? link.ownerKey;
    const group = grouped.get(key);
    if (group) group.push(link);
    else grouped.set(key, [link]);
  }
  const start = page * PAGE_SIZE;
  let end = 0;
  const visible = [...grouped].flatMap(([key, group]) => {
    const offset = end;
    end += group.length;
    const rows = group.slice(Math.max(start - offset, 0), Math.max(start + PAGE_SIZE - offset, 0));
    return rows.length ? [{ key, rows }] : [];
  });
  const roomCount = audit.rooms.filter((item) => roomNotes(item).length).length;
  const inIngress = typeof window !== "undefined" && window.location.pathname.startsWith("/api/hassio_ingress/");
  const unlocated = unlocatedNote(audit.unlocated);
  const outside = Boolean(unlocated) || audit.links.some(({ ownerKey }) => !ownerKey);

  return (
    <div className="mt-3 grid min-w-0 gap-3">
      <div className="flex flex-wrap items-end gap-2">
        {batchCount > 1 && (
          <label className="grid min-w-0 gap-1 text-xs font-medium">
            Recorder batch
            <select className={inputClass} value={batch} onChange={(event) => selectBatch(Number(event.target.value))}>
              {Array.from({ length: batchCount }, (_, index) => (
                <option key={index} value={index}>
                  Batch {index + 1} of {batchCount} · IDs {index * cap + 1}–{Math.min((index + 1) * cap, audit.eligible.length)}
                </option>
              ))}
            </select>
          </label>
        )}
        <Button disabled={Boolean(blocked) || !channels.length || loading} onClick={() => void read()}>
          Check past 7 days
        </Button>
        <Button disabled={Boolean(blocked)} onClick={() => downloadReport(audit, revision, history, byId)}>
          Download link report
        </Button>
      </div>
      <div className="grid gap-1 text-xs text-muted">
        {linkCounts(audit).map((count) => (
          <p key={count}>{count}</p>
        ))}
        {audit.linkedChannels > audit.eligible.length && <p>{skipNote}</p>}
      </div>
      <p className="text-xs text-muted">
        {batchCount > 1 && `${channels.length} in this batch, sorted by entity ID. Room and channel filters affect the list below. `}
        {channels.length
          ? "History shows recorded states. Confirm the placement and what each circuit controls in the room."
          : "Link eligible channels in NeonPlan to check their recorded states."}
      </p>
      {blocked && (
        <p role="status" className="text-xs text-warn">
          {blocked}
        </p>
      )}
      {loading && (
        <p role="status" className="text-xs text-muted">
          Reading seven days of Recorder history…
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {history && (
        <>
          <div role="status" aria-label="Recorder summary" className="grid gap-1 rounded-lg border border-line p-2 text-xs">
            <p>
              Recorder window <time dateTime={history.from}>{localDate.format(new Date(history.from))}</time> to{" "}
              <time dateTime={history.until}>{localDate.format(new Date(history.until))}</time>
            </p>
            <p className="text-muted">{historyTotals(history, byId).join(" · ")}</p>
          </div>
          <SharedInterruptions interruptions={history.interruptions} inIngress={inIngress} />
        </>
      )}
      {(audit.rooms.length > 0 || audit.links.length > 0) && (
        <div className="grid min-w-0 gap-2 border-t border-line pt-2">
          <h3 className="text-sm font-semibold">What to check next</h3>
          {roomCount > 0 && <p className="text-xs text-muted">{plural(roomCount, "room")} with drawing links to review.</p>}
          {!inIngress && audit.links.some(({ canOpenHistory }) => canOpenHistory) && <p className="text-xs text-muted">{manualHistory}</p>}
          <div className="grid min-w-0 gap-2 sm:grid-cols-3">
            <label className="grid min-w-0 gap-1 text-xs font-medium">
              Filter by room
              <select
                className={`${inputClass} min-w-0 w-full`}
                value={room}
                onChange={(event) => {
                  setRoom(event.target.value);
                  setPage(0);
                }}
              >
                <option value="">All plan rooms</option>
                {audit.rooms.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                    {roomNotes(item).length ? " · Review" : ""}
                  </option>
                ))}
                {outside && <option value="unlocated">No clear plan room</option>}
              </select>
            </label>
            <label className="grid min-w-0 gap-1 text-xs font-medium">
              Find a channel
              <input
                type="search"
                className={`${inputClass} min-w-0 w-full`}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(0);
                }}
              />
            </label>
            <label className="grid min-w-0 gap-1 text-xs font-medium">
              Show
              <select
                className={`${inputClass} min-w-0 w-full`}
                value={view}
                onChange={(event) => {
                  setView(event.target.value as View);
                  setPage(0);
                }}
              >
                <option value="review">Needs review</option>
                <option value="all">All channels</option>
                <option value="checked">This Recorder check</option>
              </select>
            </label>
          </div>
          {selected && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-2">
              <p className="min-w-0 flex-1 wrap-anywhere text-xs text-muted">{roomNotes(selected).join(" · ") || "No drawing link issues flagged."}</p>
              <Button onClick={() => checkDevices(selected.opportunity)}>Check devices</Button>
            </div>
          )}
          {(room === "unlocated" || !room) && unlocated && <p className="text-xs text-muted">{unlocated}</p>}
          {visible.map(({ key, rows }) => (
            <div key={key} className="min-w-0">
              <h4 className="wrap-anywhere text-xs font-semibold">{audit.roomsByKey.get(key)?.label ?? "No clear plan room"}</h4>
              <ul className="mt-1 divide-y divide-line border-b border-line">
                {rows.map((link) => (
                  <li key={link.id} className="grid min-w-0 gap-1 py-2 text-xs">
                    <p className="wrap-anywhere">
                      <span className="font-medium">{link.name}</span>
                      {link.name !== link.id && (
                        <>
                          {" "}
                          · <span className="text-muted">{link.id}</span>
                        </>
                      )}
                    </p>
                    <p className="wrap-anywhere text-muted">
                      {link.role} · {link.positions ? plural(link.positions, "drawing link") : "Assigned in HA"} · HA area {link.areaLabel}
                      {link.roomKeys.length > 1 &&
                        ` · Drawing rooms ${link.roomKeys.map((roomKey) => audit.roomsByKey.get(roomKey)?.opportunity.room.name).join(", ")}`}
                    </p>
                    <p className="text-muted">{[...link.issues, ...historyNotes(link, observed.get(link.id))].filter(Boolean).join(" · ")}</p>
                    {inIngress && link.canOpenHistory && (
                      <a
                        href={`/history?${new URLSearchParams({ entity_id: link.id })}`}
                        target="_top"
                        aria-label={`Open ${link.id} in Home Assistant History`}
                        className="w-fit rounded font-medium text-accent hover:underline"
                      >
                        Open in Home Assistant History
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {!visible.length && <p className="text-xs text-muted">No channels match this view.</p>}
          {filtered.length > PAGE_SIZE && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <Button disabled={page === 0} onClick={() => setPage(page - 1)}>
                Previous channels
              </Button>
              <span>
                {start + 1}–{Math.min(start + PAGE_SIZE, filtered.length)} of {filtered.length} channels
              </span>
              <Button disabled={start + PAGE_SIZE >= filtered.length} onClick={() => setPage(page + 1)}>
                Next channels
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
