import { ChevronDown, ChevronRight, HeartPulse, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import {
  HEALTH_CHECKS,
  HEALTH_CHECK_LABEL,
  HEALTH_LIMITS,
  SEVERITIES,
  type HealthCheck,
  type HealthFinding,
  type HealthOptions,
  type HealthTarget,
  type Severity,
} from "../../shared/health.ts";
import { homeDiagnosisLinks } from "../../shared/home-analysis.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { organizeEntityType } from "../../shared/organize.ts";
import { RECIPES, SETTINGS, useTaxis, type Route } from "./state.tsx";
import { DataTable, type Column } from "./data-table.tsx";
import { groupMissingReferences, HEALTH_SEVERITY_RANK, homeAssistantFindingPath, rowNextSteps, type FindingRow } from "./health-findings.ts";
import { useHealth } from "./health-provider.tsx";
import { HealthRepairsPanel, useHealthRepairs } from "./health-repairs.tsx";
import { HomeInvestigationCard } from "./home-investigation.tsx";
import { HomeMotionLightStatus } from "./home-motion-light.tsx";
import { HomeObserverStatus } from "./home-observer.tsx";
import { IntegrationIncidentCard } from "./integration-incident.tsx";
import { integrationIncidents } from "./integration-incidents.ts";
import type { HealthPart } from "./route.ts";
import { SeverityBadge } from "./health-severity.tsx";
import { MissingReferenceComparison, type MissingReferenceEvidence } from "./missing-reference-review.tsx";
import { timeAgo } from "./time.ts";
import { Button, EmptyState, Page, PageHeader, TONE_TEXT, Toolbar, inputClass, toneOfSeverity } from "./ui.tsx";

// ---------------------------------------------------------------------------
// Where a finding leads.
// ---------------------------------------------------------------------------

export function targetRoute(t: HealthTarget): Route {
  switch (t.page) {
    case "area":
      return { page: "areas", sel: { kind: "area", id: t.areaId }, tab: t.tab };
    case "parameters":
      return t.tab === "recipes" ? RECIPES : { page: "parameters", tab: t.tab };
    case "recipes":
      return RECIPES;
    case "settings":
      return SETTINGS;
  }
}

// An entity's place in Taxis: its area's Entities tab, or the Entities page for
// one that sits in no area.
function entityRoute(h: Hierarchy, id: string): Route | null {
  const e = h.entities[id];
  if (!e) return null;
  return e.areaId ? { page: "areas", sel: { kind: "area", id: e.areaId }, tab: "devices-entities" } : { page: "organize", type: organizeEntityType(e), id };
}

// ---------------------------------------------------------------------------
// The table of findings, used by the page and by an area's Health tab.
// ---------------------------------------------------------------------------

function subjectOf(f: FindingRow): string {
  if (f.related) return `${f.related.length} items`;
  if (f.item) return f.item.name;
  return f.entity ?? "";
}

export function FindingsTable({
  h,
  findings,
  go,
  showArea = true,
  search,
  referenceEvidence,
  linked,
  ready = true,
}: {
  h: Hierarchy;
  findings: HealthFinding[];
  go: (r: Route) => void;
  showArea?: boolean;
  search?: { value: string; onChange: (value: string) => void; placeholder?: string; label?: string };
  referenceEvidence?: MissingReferenceEvidence & { findings: readonly HealthFinding[] };
  // The row a link asked for: opened and scrolled into view.
  linked?: string;
  // The page above the table has its content.
  ready?: boolean;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(linked ? [linked] : []));
  const table = useRef<HTMLDivElement>(null);
  useScrollToLink(Boolean(linked), ready, () => table.current?.querySelector("tr[data-linked]")?.scrollIntoView({ block: "center" }));
  const rows = useMemo(() => groupMissingReferences(findings), [findings]);
  const flip = (id: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const areasOf = (f: FindingRow) => [...new Set((f.related ?? [f]).flatMap((finding) => (finding.area ? [finding.area] : [])))];
  const areaNames = (f: FindingRow) =>
    areasOf(f)
      .map((id) => h.areas[id]?.name ?? id)
      .join(", ");
  const columns: Column<FindingRow>[] = [
    {
      id: "severity",
      header: "Severity",
      priority: 1,
      nowrap: true,
      minWidth: 96,
      sort: (f) => HEALTH_SEVERITY_RANK[f.severity],
      cell: (f) => <SeverityBadge severity={f.severity} />,
    },
    {
      id: "check",
      header: "Check",
      priority: 3,
      nowrap: true,
      minWidth: 110,
      sort: (f) => HEALTH_CHECK_LABEL[f.check],
      cell: (f) => <span className="text-muted">{HEALTH_CHECK_LABEL[f.check]}</span>,
      text: (f) => HEALTH_CHECK_LABEL[f.check],
    },
    ...(showArea
      ? [
          {
            id: "area",
            header: "Area",
            priority: 2,
            minWidth: 110,
            sort: (f: FindingRow) => areaNames(f) || null,
            text: areaNames,
            cell: (f: FindingRow) => {
              const ids = areasOf(f);
              return ids.length > 0 ? (
                <div className="flex flex-col items-start gap-0.5">
                  {ids.map((id) =>
                    h.areas[id] ? (
                      <button
                        key={id}
                        type="button"
                        className="text-left text-accent hover:underline"
                        onClick={() => go({ page: "areas", sel: { kind: "area", id }, tab: "overview" })}
                      >
                        {h.areas[id].name}
                      </button>
                    ) : (
                      <span key={id}>{id}</span>
                    ),
                  )}
                </div>
              ) : (
                <span className="text-muted">–</span>
              );
            },
          } satisfies Column<FindingRow>,
        ]
      : []),
    {
      id: "title",
      header: "What",
      priority: 1,
      minWidth: 220,
      sticky: false,
      sort: (f) => f.title,
      cell: (f) => {
        const expanded = open.has(f.id);
        const Chevron = expanded ? ChevronDown : ChevronRight;
        return (
          <button type="button" aria-expanded={expanded} onClick={() => flip(f.id)} className="flex items-start gap-1 text-left hover:text-accent">
            <Chevron className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className={f.related ? "break-all" : undefined}>{f.title}</span>
          </button>
        );
      },
    },
    {
      id: "subject",
      header: "Subject",
      priority: 2,
      minWidth: 160,
      maxWidth: 300,
      truncate: true,
      sort: (f) => subjectOf(f),
      text: (f) => subjectOf(f),
      cell: (f) => (
        <span className="text-xs text-muted">{f.related || f.item ? subjectOf(f) : f.entity ? <code className="font-mono">{f.entity}</code> : null}</span>
      ),
    },
  ];
  return (
    <div ref={table} className="min-w-0">
      <DataTable
        rowAttrs={(f) => (f.id === linked ? { "data-linked": "" } : {})}
        id={showArea ? "health-findings" : "health-findings-area"}
        label="Findings"
        search={search}
        rows={rows}
        rowKey={(f) => f.id}
        columns={columns}
        defaultSort={{ key: "severity", dir: "asc" }}
        empty={<EmptyState>Nothing here.</EmptyState>}
        rowDetail={(f) =>
          open.has(f.id) ? (
            <div className="bg-sunken/50 px-3 pb-3 pt-1">
              {f.related && f.entity && referenceEvidence && f.related.some((finding) => finding.referenceReview?.[f.entity!]) ? (
                <MissingReferenceComparison
                  key={h.fetchedAt + ":" + referenceEvidence.reportRead + ":" + f.entity}
                  h={h}
                  id={f.entity}
                  findings={referenceEvidence.findings}
                  evidence={referenceEvidence}
                  go={go}
                />
              ) : f.related ? (
                <div className="flex max-w-[80ch] flex-col gap-2">
                  <p>{f.detail}</p>
                  <ul aria-label="Affected items" className="divide-y divide-line">
                    {f.related.map((finding) => (
                      <li key={finding.id} className="flex flex-col gap-2 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <SeverityBadge severity={finding.severity} />
                          <span className="font-medium">{finding.item?.name}</span>
                          {finding.area && h.areas[finding.area] && <span className="text-xs text-muted">{h.areas[finding.area].name}</span>}
                        </div>
                        <FindingDetail h={h} f={finding} go={go} />
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <FindingDetail h={h} f={f} go={go} />
              )}
              {showArea && (
                <FindingLinks
                  h={h}
                  row={f}
                  rows={rows}
                  go={go}
                  details={Boolean(f.related && f.entity && referenceEvidence && f.related.some((finding) => finding.referenceReview?.[f.entity!]))}
                />
              )}
            </div>
          ) : null
        }
      />
    </div>
  );
}

// The next step, the rooms and the helpers behind a row. `details` repeats each
// item's own words where the comparison does not show them.
function FindingLinks({ h, row, rows, go, details }: { h: Hierarchy; row: FindingRow; rows: readonly FindingRow[]; go: (r: Route) => void; details: boolean }) {
  const findings = [...(row.related ?? [row])];
  const links = homeDiagnosisLinks(h, { findings });
  const steps = rowNextSteps(row, rows);
  const groups = [
    { label: "Rooms", ids: links.areas, name: (id: string) => h.areas[id].name, to: (id: string): Route => ({ page: "guide", areaId: id }) },
    {
      label: "Affected helpers",
      ids: links.helpers,
      name: (id: string) => h.entities[id].name,
      to: (id: string): Route => ({ page: "organize", type: "helpers", id }),
    },
  ];
  return (
    <div className="mt-2 grid max-w-[80ch] gap-1">
      {steps.map((step) => (
        <p key={step}>Next step: {step}</p>
      ))}
      {details && (
        <ul className="grid gap-0.5 text-xs text-muted">
          {findings.map((finding) => (
            <li key={finding.id} className="wrap-anywhere">
              {finding.detail || finding.title}
            </li>
          ))}
        </ul>
      )}
      {groups.map(
        ({ label, ids, name, to }) =>
          ids.length > 0 && (
            <div key={label} role="group" aria-label={label} className="flex flex-wrap items-baseline gap-2 text-xs">
              <span className="text-muted">{label}</span>
              {ids.map((id) => (
                <button key={id} type="button" className="wrap-anywhere text-left font-medium text-accent hover:underline" onClick={() => go(to(id))}>
                  {name(id)}
                </button>
              ))}
            </div>
          ),
      )}
    </div>
  );
}

function FindingDetail({ h, f, go }: { h: Hierarchy; f: HealthFinding; go: (r: Route) => void }) {
  const { propose, busy } = useTaxis();
  const entities = f.entities ?? (f.entity ? [f.entity] : []);
  const fix = f.fix;
  const itemEntity = f.item?.entityId ? h.entities[f.item.entityId] : undefined;
  const haPath =
    f.item && typeof window !== "undefined" && window.location.pathname.startsWith("/api/hassio_ingress/") ? homeAssistantFindingPath(f.item) : null;
  return (
    <div className="flex max-w-[80ch] flex-col gap-2">
      <p>{f.detail}</p>
      {f.item && (
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
          <span>
            {f.item.kind[0].toUpperCase() + f.item.kind.slice(1)} “{f.item.name}”{f.item.entityId && <code className="ml-1 font-mono">{f.item.entityId}</code>}.
            {!haPath && " Edit it in Home Assistant."}
          </span>
          {haPath && (
            <a className="text-accent hover:underline" href={haPath} target="_blank" rel="noreferrer" aria-label={`Open ${f.item.name} in Home Assistant`}>
              Open in Home Assistant
            </a>
          )}
          {itemEntity && (
            <button
              type="button"
              className="text-accent hover:underline"
              onClick={() => go({ page: "organize", type: organizeEntityType(itemEntity), id: itemEntity.entityId })}
              aria-label={`Find ${f.item.name} in Taxis`}
            >
              Find in Taxis
            </button>
          )}
        </div>
      )}
      {entities.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-xs">
          {entities.slice(0, 12).map((id) => {
            const route = entityRoute(h, id);
            return (
              <li key={id} className="flex flex-wrap items-center gap-x-2">
                <code className="font-mono">{id}</code>
                {h.entities[id] ? <span className="text-muted">{h.entities[id].name}</span> : <span className="text-danger">not in Home Assistant</span>}
                {route && (
                  <button type="button" className="text-accent hover:underline" onClick={() => go(route)}>
                    Open
                  </button>
                )}
              </li>
            );
          })}
          {entities.length > 12 && <li className="text-muted">and {entities.length - 12} more</li>}
        </ul>
      )}
      {fix && (
        <div className="flex flex-wrap items-center gap-2">
          {fix.kind === "changes" ? (
            <>
              <Button tone="primary" disabled={busy} onClick={() => void propose(fix.inputs)}>
                {fix.label}
              </Button>
              <span className="text-xs text-muted">Adds to the list of changes; nothing is written until you apply it.</span>
            </>
          ) : (
            <Button onClick={() => go(targetRoute(fix.to))}>{fix.label}</Button>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The page.
// ---------------------------------------------------------------------------

const NOTE =
  "Rule-based checks over what Taxis reads from Home Assistant: no AI, and nothing here changes anything. Some findings offer a fix, which only adds changes to the list for you to review and apply.";

export function HealthPage({
  h,
  go,
  initialCheck = "all",
  finding,
  part,
}: {
  h: Hierarchy;
  go: (r: Route) => void;
  initialCheck?: HealthCheck | "all";
  finding?: string;
  part?: HealthPart;
}) {
  const { report, loading, error, options, setOptions, refresh } = useHealth();
  const { result: repairs, loading: repairsLoading, refresh: refreshRepairs } = useHealthRepairs();
  const [severity, setSeverity] = useState<Severity | "all">("all");
  const [check, setCheck] = useState(initialCheck);
  const [area, setArea] = useState<string>("all");
  const [query, setQuery] = useState("");

  const findings = report?.findings ?? [];
  const areaIds = useMemo(
    () =>
      [...new Set(findings.map((f) => f.area).filter((a): a is string => Boolean(a)))].sort((a, b) =>
        (h.areas[a]?.name ?? a).localeCompare(h.areas[b]?.name ?? b),
      ),
    [findings, h],
  );
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return findings.filter(
      (f) =>
        (severity === "all" || f.severity === severity) &&
        (check === "all" || f.check === check) &&
        (area === "all" || (area === "none" ? !f.area : f.area === area)) &&
        (!q || `${f.title} ${f.detail} ${f.entity ?? ""} ${f.item?.name ?? ""}`.toLowerCase().includes(q)),
    );
  }, [findings, severity, check, area, query]);

  return (
    <Page>
      <PageHeader
        title="Health"
        icon={<HeartPulse className="size-5 text-accent" aria-hidden />}
        description={NOTE}
        actions={
          <>
            {report && <span className="text-xs text-muted">Checked {timeAgo(report.generatedAt)}</span>}
            <Button
              onClick={() => {
                void refresh();
                void refreshRepairs();
              }}
              disabled={loading}
            >
              {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <RefreshCw className="size-4" aria-hidden />}
              Check again
            </Button>
          </>
        }
      />

      <HealthRepairsPanel result={repairs} loading={repairsLoading} />

      <HealthBackground h={h} go={go} part={part} ready={report !== null && repairs !== null} />

      {error && (
        <p role="alert" className="text-[13px] text-danger">
          Taxis couldn't run the checks. {error}
        </p>
      )}

      {!report ? (
        !error && <p className="text-[13px] text-muted">Running the checks…</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2.5">
            {SEVERITIES.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={severity === s}
                onClick={() => setSeverity(severity === s ? "all" : s)}
                className={`flex flex-col items-start gap-0.5 rounded-lg border bg-surface px-3 py-2 text-left ${severity === s ? "border-accent" : "border-line hover:border-accent/50"}`}
              >
                <span className={`text-2xl font-semibold tabular-nums ${report.counts[s] > 0 ? TONE_TEXT[toneOfSeverity(s)] : "text-muted"}`}>
                  {report.counts[s]}
                </span>
                <SeverityBadge severity={s} />
              </button>
            ))}
          </div>

          <Toolbar label="Health filters" className="items-end">
            <div className="flex flex-col gap-1">
              <label htmlFor="health-check" className="text-xs font-medium text-muted">
                Check
              </label>
              <select id="health-check" className={`${inputClass} w-56!`} value={check} onChange={(e) => setCheck(e.target.value as HealthCheck | "all")}>
                <option value="all">All checks · {report.findings.length}</option>
                {HEALTH_CHECKS.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label} · {report.byCheck[c.key]}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="health-area" className="text-xs font-medium text-muted">
                Area
              </label>
              <select id="health-area" className={`${inputClass} w-48!`} value={area} onChange={(e) => setArea(e.target.value)}>
                <option value="all">All areas</option>
                <option value="none">Not in an area</option>
                {areaIds.map((id) => (
                  <option key={id} value={id}>
                    {h.areas[id]?.name ?? id}
                  </option>
                ))}
              </select>
            </div>
            <Thresholds options={options} onChange={setOptions} />
          </Toolbar>

          <p className="text-xs text-muted">
            {shown.length} of {findings.length} finding{findings.length === 1 ? "" : "s"}. Looked at {report.checked.entities.toLocaleString()} entities,{" "}
            {report.checked.automations} automations, {report.checked.scripts} scripts, {report.checked.scenes} scenes and {report.checked.dashboards}{" "}
            dashboards.
          </p>

          {findings.length === 0 ? (
            <EmptyState>Nothing to look at: no check found anything.</EmptyState>
          ) : (
            <FindingsTable
              h={h}
              findings={shown}
              go={go}
              search={{ value: query, onChange: setQuery, label: "Search health findings", placeholder: "Name or entity id" }}
              referenceEvidence={{ reportRead: report.readAt, checking: loading || Boolean(error), findings }}
              linked={finding}
              ready={repairs !== null}
            />
          )}
        </>
      )}
    </Page>
  );
}

// What the Overview only counts or names, folded: the failing integrations, the
// background checks and what the scan could see.
function HealthBackground({ h, go, part, ready }: { h: Hierarchy; go: (r: Route) => void; part?: HealthPart; ready: boolean }) {
  const { report, loading, error } = useHealth();
  const { incidents, missingEntryCount } = useMemo(() => integrationIncidents(h), [h]);
  const noEntries = Object.keys(h.configEntries).length === 0;
  const unchecked = noEntries || missingEntryCount > 0;
  return (
    <div className="grid min-w-0 gap-1.5">
      {incidents.length > 0 && (
        <Fold title={`Integrations with a problem (${incidents.length})`} linked={part === "integrations"} ready={ready}>
          <section aria-label="Integration issues" className="grid gap-2">
            {report && Date.parse(report.readAt) > Date.parse(h.fetchedAt) && (
              <p className="text-xs text-warn">Integration evidence uses an earlier Home Assistant read. Use Refresh to update the home inventory.</p>
            )}
            {incidents.map((incident) => (
              <IntegrationIncidentCard key={incident.entry.id} incident={incident} h={h} go={go} />
            ))}
          </section>
        </Fold>
      )}
      <Fold title="Background checks" linked={part === "background"} ready={ready}>
        <p className="text-muted">The supervised Taxis app runs these on its own.</p>
        <HomeInvestigationCard go={go} healthReadAt={!error && !loading ? report?.readAt : undefined} />
        <HomeObserverStatus go={go} />
        <HomeMotionLightStatus h={h} go={go} />
      </Fold>
      {report && (
        <Fold
          title={
            <>
              What was checked
              {(report.notes.length > 0 || unchecked) && <span className="ml-2 font-normal text-warn">Some evidence could not be checked</span>}
            </>
          }
          ready={ready}
        >
          {unchecked && (
            <p>
              {noEntries
                ? "Home Assistant returned no integration status entries."
                : `Home Assistant did not provide status for ${missingEntryCount} linked integration ${missingEntryCount === 1 ? "entry" : "entries"}.`}
            </p>
          )}
          {report.notes.length > 0 && (
            <ul className="list-disc space-y-1 pl-4">
              {report.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
          <p>This scan checks configuration and reporting state. Run decisions require Home Assistant trace evidence.</p>
        </Fold>
      )}
    </div>
  );
}

// Brings what a link asked for into view, and again when the page above it has its
// content, which moves it. Never once the person has scrolled or used the page.
function useScrollToLink(linked: boolean, ready: boolean, scroll: () => void) {
  const taken = useRef(false);
  useEffect(() => {
    if (!linked) return;
    const events = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const take = () => {
      taken.current = true;
    };
    for (const event of events) window.addEventListener(event, take, { capture: true, passive: true });
    return () => {
      for (const event of events) window.removeEventListener(event, take, { capture: true });
    };
  }, [linked]);
  useEffect(() => {
    if (!linked || taken.current) return;
    const frame = requestAnimationFrame(scroll);
    return () => cancelAnimationFrame(frame);
  }, [linked, ready]);
}

// A closed block that a link can open. Its content is read only while open.
function Fold({ title, linked = false, ready, children }: { title: ReactNode; linked?: boolean; ready: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(linked);
  const ref = useRef<HTMLDetailsElement>(null);
  useScrollToLink(linked, ready, () => ref.current?.scrollIntoView({ block: "start" }));
  return (
    <details ref={ref} open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className="min-w-0 rounded-lg border border-line bg-surface">
      <summary className="cursor-pointer rounded-lg px-3 py-2 text-[13px] font-medium hover:bg-sunken">{title}</summary>
      {open && <div className="grid min-w-0 gap-2 px-3 pb-3 text-xs">{children}</div>}
    </details>
  );
}

// The two thresholds, applied when the box is left or Enter is pressed.
function Thresholds({ options, onChange }: { options: HealthOptions; onChange: (o: HealthOptions) => void }) {
  return (
    <div className="flex items-end gap-3">
      <Threshold id="health-hours" label="Not reporting after (hours)" k="unavailableHours" options={options} onChange={onChange} />
      <Threshold id="health-days" label="No run for (days)" k="staleDays" options={options} onChange={onChange} />
    </div>
  );
}

function Threshold({
  id,
  label,
  k,
  options,
  onChange,
}: {
  id: string;
  label: string;
  k: keyof HealthOptions;
  options: HealthOptions;
  onChange: (o: HealthOptions) => void;
}) {
  const [draft, setDraft] = useState(String(options[k]));
  useEffect(() => setDraft(String(options[k])), [options, k]);
  const { min, max } = HEALTH_LIMITS[k];
  const commit = () => {
    const n = Math.round(Number(draft));
    const next = Number.isFinite(n) && draft.trim() !== "" ? Math.min(max, Math.max(min, n)) : options[k];
    setDraft(String(next));
    if (next !== options[k]) onChange({ ...options, [k]: next });
  };
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted">
        {label}
      </label>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        className={`${inputClass} w-28!`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// An area's Health tab: the findings about this area.
// ---------------------------------------------------------------------------

export function useAreaFindings(areaId: string): { findings: HealthFinding[]; ready: boolean; error: string | null } {
  const { report, error } = useHealth();
  const findings = useMemo(() => (report ? report.findings.filter((f) => f.area === areaId) : []), [report, areaId]);
  return { findings, ready: report !== null, error };
}

export function AreaFindings({ h, areaId, go }: { h: Hierarchy; areaId: string; go: (r: Route) => void }) {
  const { findings, ready, error } = useAreaFindings(areaId);
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">Checks{ready ? ` · ${findings.length}` : ""}</h2>
      {error && !ready ? (
        <p role="alert" className="text-[13px] text-danger">
          Taxis couldn't run the checks. {error}
        </p>
      ) : !ready ? (
        <p className="text-[13px] text-muted">Running the checks…</p>
      ) : findings.length === 0 ? (
        <p className="text-[13px] text-muted">No check found anything about this area.</p>
      ) : (
        <FindingsTable h={h} findings={findings} go={go} showArea={false} />
      )}
    </section>
  );
}
