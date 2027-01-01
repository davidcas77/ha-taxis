import { ArrowRight, CircleAlert, Download, FileText, Info, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { HomeRoomReport, RoomReportAction, RoomReportIssue } from "../../shared/home-room-report.ts";
import { organizeEntityType } from "../../shared/organize.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { rememberRoomAutomationSelection } from "./guide-room-selection.ts";
import {
  countLabel,
  equipmentReadings,
  equipmentTotals,
  filterReportRooms,
  homeRoomReportText,
  reportHelperLabels,
  reportIntegrationEvidence,
  reportNotes,
  reportPriorities,
  type ReportFilter,
  type ReportReadState,
  type ReportRoom,
} from "./home-room-report-view-data.ts";
import type { IntegrationIncidentEvidence } from "./integration-incidents.ts";
import type { Route } from "./route.ts";
import { Badge, Button, Card, EmptyState, Field, inputClass, SearchField } from "./ui.tsx";

const filtersKey = "taxis:rooms:home-report-filters";

function readReportFilters(): { query: string; filter: ReportFilter } {
  try {
    const saved = JSON.parse(sessionStorage.getItem(filtersKey) ?? "null");
    if (saved && typeof saved.query === "string") {
      const filter = Object.keys(reportPriorities).find((key) => key === saved.filter) as ReportFilter | undefined;
      return { query: saved.query, filter: filter ?? "all" };
    }
  } catch {
    // Report filters are available with or without session storage.
  }
  return { query: "", filter: "all" };
}

function downloadReport(value: string) {
  const url = URL.createObjectURL(new Blob([value], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "taxis-whole-home-report.txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function HomeRoomReportView({
  h,
  report,
  integrations,
  read,
  areaChanges,
  openRoute,
  retryGuide,
  retryRecipes,
}: {
  h: Hierarchy;
  report: HomeRoomReport;
  integrations: IntegrationIncidentEvidence;
  read: ReportReadState;
  areaChanges: boolean;
  openRoute: (route: Route) => void;
  retryGuide: () => void;
  retryRecipes: () => void;
}) {
  const [filters, setFilters] = useState(readReportFilters);
  const { query, filter } = filters;
  useEffect(() => {
    try {
      sessionStorage.setItem(filtersKey, JSON.stringify(filters));
    } catch {
      // Report filters still work if storage is unavailable.
    }
  }, [filters]);

  const rooms = useMemo(() => filterReportRooms(report.rooms, filter, query), [report.rooms, filter, query]);
  const totals = useMemo(() => {
    const count = { attention: 0, review: 0, ready: 0, "no-evidence": 0 };
    for (const room of report.rooms) count[room.priority] += 1;
    return count;
  }, [report.rooms]);
  const { assessed, areas, unassigned } = report.coverage;
  const timestamp = new Date(h.fetchedAt);
  const notes = reportNotes(report, read, areaChanges);
  const integration = reportIntegrationEvidence(integrations, Object.keys(h.configEntries).length > 0);
  const pristineFilters = filter === "all" && !query.trim();
  const coverageDetails = (
    <div className="grid gap-2.5">
      {Number.isFinite(timestamp.getTime()) && (
        <p className="text-xs text-muted">
          Home Assistant read <time dateTime={h.fetchedAt}>{timestamp.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>
        </p>
      )}
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {Object.entries(reportPriorities).map(([key, { label }]) => (
          <div className="grid gap-1 rounded-md border border-line bg-bg px-2.5 py-2" key={key}>
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="text-lg leading-tight font-semibold tabular-nums">{totals[key as ReportRoom["priority"]]}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex max-w-[64ch] items-start gap-1.5 text-xs text-muted">
          <Sparkles className="mt-0.5 size-3.5 shrink-0 text-accent" aria-hidden />
          <span>
            Open <strong>Ask Taxis</strong>, then <strong>Assistant context</strong> and choose <strong>Anonymous whole-home report</strong> for AI advice. The
            download includes local names.
          </span>
        </p>
        {unassigned > 0 && (
          <Button tone="ghost" onClick={() => openRoute({ page: "areas", sel: { kind: "unassigned" }, tab: "overview" })}>
            {countLabel(unassigned, "unassigned entity", "unassigned entities")} <ArrowRight className="size-3.5" aria-hidden />
          </Button>
        )}
      </div>
    </div>
  );

  const openAction = (room: ReportRoom, action: RoomReportAction, helperId?: string | null) => {
    if (action.kind === "changes") {
      openRoute({ page: "changes" });
      return;
    }
    if (action.kind === "helpers") {
      const entity = helperId ? h.entities[helperId] : undefined;
      if (entity) openRoute({ page: "organize", type: organizeEntityType(entity), id: entity.entityId });
      else openRoute({ page: "parameters", tab: "helpers" });
      return;
    }
    if (action.kind === "equipment" || (action.kind === "outcome" && action.outcome)) {
      rememberRoomAutomationSelection(room.areaId, { record: action.outcome ?? "equipment", step: "equipment" });
    }
    openRoute({ page: "guide", areaId: room.areaId });
  };

  return (
    <section aria-labelledby="home-room-report-title" className="grid min-w-0 gap-3 pb-8 sm:gap-4">
      <Card className="grid gap-2 sm:gap-3" tone="accent">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <h2 id="home-room-report-title" className="flex items-center gap-2 text-base font-semibold">
              <FileText className="size-4 shrink-0 text-accent" aria-hidden /> Whole-home report
            </h2>
            <p className="text-xs text-muted">
              {assessed} of {areas} rooms assessed
              {totals.attention > 0 && ` · ${countLabel(totals.attention, "room")} with equipment issues`}
            </p>
          </div>
          <Button
            className="min-h-9"
            aria-label="Download local report"
            onClick={() => downloadReport(homeRoomReportText(report, h.fetchedAt, read, areaChanges))}
          >
            <Download className="size-4" aria-hidden />{" "}
            <span>
              Download<span className="hidden sm:inline"> local report</span>
            </span>
          </Button>
        </div>
        <p className="text-xs text-muted">
          Equipment issues count unavailable or disabled equipment. Room by room also tracks integration, assignment, rule and reading follow-ups.
        </p>
        {(integration.status || integration.coverage) && (
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-line pt-2 text-xs">
            <div className="min-w-0 space-y-0.5">
              {integration.status && (
                <p className="break-words text-warn">
                  {(read.loading || read.stale) && "Previous read · "}
                  {integration.status}
                </p>
              )}
              {integration.coverage && <p className="text-muted">{integration.coverage}</p>}
            </div>
            {integration.status && (
              <Button tone="ghost" onClick={() => openRoute({ page: "health", part: "integrations" })}>
                Integration details in Health <ArrowRight className="size-3.5" aria-hidden />
              </Button>
            )}
          </div>
        )}
        <details className="border-t border-line sm:hidden">
          <summary className="cursor-pointer py-2 text-xs font-medium text-accent">Report details and Ask Taxis</summary>
          {coverageDetails}
        </details>
        <div className="hidden sm:block">{coverageDetails}</div>
      </Card>

      {notes.length > 0 && (
        <ul aria-label="Report coverage" className="grid gap-1.5">
          {notes.map(({ kind, text, retry }) => (
            <li key={text}>
              <div
                role={kind === "warning" ? "alert" : "status"}
                className={`flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs ${kind === "warning" ? "border-warn/30 bg-warn-soft text-warn" : "border-line bg-surface text-muted"}`}
              >
                {kind === "warning" ? (
                  <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                ) : (
                  <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                )}
                <p className="min-w-0 flex-1 self-center">{text}</p>
                {retry && (
                  <Button
                    onClick={retry === "guide" ? retryGuide : retryRecipes}
                    aria-label={retry === "guide" ? "Retry reading room decisions" : "Retry reading automation installation"}
                  >
                    Retry
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="grid grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] items-end gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 pb-0.5 [&_label]:min-w-0">
          <SearchField value={query} onChange={(value) => setFilters({ query: value, filter })} placeholder="Search report" label="Search whole-home report" />
        </div>
        <Field label="Report findings" htmlFor="home-report-priority">
          <select
            id="home-report-priority"
            className={`${inputClass} min-h-9`}
            value={filter}
            onChange={(event) => setFilters({ query, filter: event.target.value as ReportFilter })}
          >
            <option value="all">All priorities</option>
            {Object.entries(reportPriorities).map(([key, { label }]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      </div>

      {rooms.length > 0 ? (
        <>
          <p role="status" className={pristineFilters ? "sr-only text-xs text-muted sm:not-sr-only" : "text-xs text-muted"}>
            {countLabel(rooms.length, "room")} · Highest priority first
          </p>
          <ol className="grid min-w-0 gap-3">
            {rooms.map((room) => (
              <li key={room.areaId} className="min-w-0">
                <ReportRoomCard
                  room={room}
                  openRoom={() => openRoute({ page: "guide", areaId: room.areaId })}
                  openAction={(action, helperId) => openAction(room, action, helperId)}
                />
              </li>
            ))}
          </ol>
        </>
      ) : (
        <EmptyState>No rooms match these filters.</EmptyState>
      )}
    </section>
  );
}

function ReportRoomCard({
  room,
  openRoom,
  openAction,
}: {
  room: ReportRoom;
  openRoom: () => void;
  openAction: (action: RoomReportAction, helperId?: string | null) => void;
}) {
  const priority = reportPriorities[room.priority];
  const [first, ...otherIssues] = room.issues;
  const next = room.next;
  const hasDetails = otherIssues.length > 0 || room.outcomes.length > 0 || room.helpers.length > 0;
  const readings = equipmentReadings(room.equipment).filter(({ count }) => count > 0);
  const issueHelper = (issue: RoomReportIssue) => room.helpers.find(({ key }) => key === issue.helper)?.existingEntityId;
  return (
    <article aria-labelledby={`home-report-room-${room.ref}`}>
      <Card className="grid gap-3" tone={room.priority === "attention" ? "warn" : undefined}>
        <header className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="grid min-w-0 flex-1 gap-0.5">
            <p className="text-xs text-muted wrap-anywhere">
              Room {room.ref} · <bdi>{room.floor ?? "No floor"}</bdi>
            </p>
            <h3 id={`home-report-room-${room.ref}`} className="text-sm font-semibold wrap-anywhere">
              <bdi>{room.name}</bdi>
            </h3>
          </div>
          <Badge tone={priority.tone}>{priority.label}</Badge>
          <Button tone="ghost" className="min-h-8" onClick={openRoom} aria-label={`Open room ${room.name}`}>
            Open room <ArrowRight className="size-3.5" aria-hidden />
          </Button>
        </header>
        {first ? (
          <IssueRow issue={first} open={() => openAction(first.next, issueHelper(first))} />
        ) : next && next.kind !== "room" ? (
          <Button tone="ghost" className="justify-self-start" onClick={() => openAction(next)}>
            {next.label} <ArrowRight className="size-3.5" aria-hidden />
          </Button>
        ) : null}
        <dl className="grid grid-cols-2 gap-2 border-y border-line py-2 sm:grid-cols-4">
          {equipmentTotals(room.equipment).map(({ count, label }) => (
            <div key={label} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
              <dt className="order-2 text-xs text-muted">{label}</dt>
              <dd className="text-sm font-semibold tabular-nums">{count}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-muted">
          {readings.length ? readings.map(({ count, label }) => `${count} ${label.toLowerCase()}`).join(" · ") : "No equipment readings classified."}
        </p>
        {hasDetails && (
          <details className="rounded-md border border-line bg-bg text-xs">
            <summary className="cursor-pointer rounded-md px-2.5 py-2 font-medium hover:bg-sunken">
              {[
                otherIssues.length ? countLabel(otherIssues.length, "more finding") : "",
                room.outcomes.length ? countLabel(room.outcomes.length, "outcome") : "",
                room.helpers.length ? countLabel(room.helpers.length, "helper") : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </summary>
            <div className="grid gap-3 border-t border-line px-2.5 py-2.5">
              {otherIssues.length > 0 && (
                <ul className="grid gap-2">
                  {otherIssues.map((issue, index) => (
                    <li key={index}>
                      <IssueRow issue={issue} open={() => openAction(issue.next, issueHelper(issue))} />
                    </li>
                  ))}
                </ul>
              )}
              {room.outcomes.length > 0 && (
                <section aria-label="Outcome prerequisites" className="grid gap-1.5">
                  <h4 className="font-semibold">Outcome prerequisites</h4>
                  <ul className="divide-y divide-line">
                    {room.outcomes.map(({ key, label, selected, required, reporting }) => (
                      <li key={key} className="flex flex-wrap items-center justify-between gap-1 py-1">
                        <div className="grid min-w-0 gap-0.5">
                          <span className="font-medium">
                            {label}
                            {selected ? " · Saved goal" : ""}
                          </span>
                          <span className="text-muted">
                            {reporting} of {required} requirements have reporting sources
                          </span>
                        </div>
                        <Button tone="ghost" onClick={() => openAction({ kind: "outcome", label, outcome: key })} aria-label={`Open ${label.toLowerCase()}`}>
                          Open outcome <ArrowRight className="size-3.5" aria-hidden />
                        </Button>
                      </li>
                    ))}
                  </ul>
                  <p className="text-muted">Open the room to check saved automations and run a room test.</p>
                </section>
              )}
              {room.helpers.length > 0 && (
                <section aria-label="Helper guidance" className="grid gap-1.5">
                  <h4 className="font-semibold">Helper guidance</h4>
                  <ul className="divide-y divide-line">
                    {room.helpers.map(({ key, label, entityId, status, reason, next, existingEntityId }) => (
                      <li key={key} className="grid min-w-0 gap-0.5 py-1.5 wrap-anywhere">
                        <span className="font-medium">
                          <bdi>{label}</bdi> · {reportHelperLabels[status]}
                        </span>
                        <code className="text-muted">
                          <bdi>{entityId}</bdi>
                        </code>
                        <p className="text-muted">{reason}</p>
                        <div className="flex flex-wrap gap-1">
                          <Button tone="ghost" onClick={() => openAction(next, existingEntityId)}>
                            {next.label} <ArrowRight className="size-3.5" aria-hidden />
                          </Button>
                          {existingEntityId && next.kind === "helpers" && (
                            <Button tone="ghost" onClick={() => openAction(next)}>
                              Open helper planner <ArrowRight className="size-3.5" aria-hidden />
                            </Button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          </details>
        )}
      </Card>
    </article>
  );
}

function IssueRow({ issue, open }: { issue: RoomReportIssue; open: () => void }) {
  return (
    <div className="grid min-w-0 gap-1 border-l-2 border-accent/50 bg-sunken px-2.5 py-2 text-xs wrap-anywhere">
      <p className="font-semibold">{issue.label}</p>
      <p className="text-muted">{issue.detail}</p>
      {issue.entityIds.length > 0 && (
        <p className="text-muted">
          <bdi>{issue.entityIds.join(", ")}</bdi>
        </p>
      )}
      <Button tone="ghost" className="justify-self-start text-left text-accent" onClick={open}>
        {issue.next.label} <ArrowRight className="size-3.5 shrink-0" aria-hidden />
      </Button>
    </div>
  );
}
