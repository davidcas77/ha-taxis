import { ChevronDown, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { HandoverRow } from "../../shared/handover.ts";
import { cellAutomationId } from "./recipe-status.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import { automationRows, controlsText, filterRows, groupAutomations, startsClosed, WHOSE, type AutomationRow, type Whose } from "./automations-data.ts";
import { ago } from "./go-live-data.ts";
import { useHealthResults } from "./health-provider.tsx";
import { useOwnControls } from "./own-controls.ts";
import { useRecipeCells } from "./recipes.tsx";
import { AreaMultiSelect, FilterChips, useAreaFilter } from "./records.tsx";
import { BUTTONS, DESCRIBE, GUIDE, HOUSE_RECIPES, type Route } from "./route.ts";
import { useTaxis } from "./state.tsx";
import { useStoredValue } from "./storage.ts";
import { Badge, Button, Card, EmptyState, PageHeader, SearchField, Section, Toolbar } from "./ui.tsx";

// Every automation in the home (docs/design/automations-page.md). Nothing is
// switched here: Go live and Describe do that.

const isWhose = (v: unknown): v is Whose | "" => v === "" || (typeof v === "string" && Object.hasOwn(WHOSE, v));

export function AutomationsList({ h, go }: { h: Hierarchy; go: (r: Route) => void }) {
  const { changes, naming, reload } = useTaxis();
  const [handover, setHandover] = useState<{ rows: HandoverRow[] | null; error: string | null; loading: boolean }>({
    rows: null,
    error: null,
    loading: true,
  });
  // Its own count, so that Try again reads it even when Home Assistant gives nothing new.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void api.handover().then((r) => {
      if (active) setHandover({ rows: r.ok ? r.rows : null, error: r.ok ? null : r.error, loading: false });
    });
    return () => {
      active = false;
    };
  }, [h.fetchedAt, attempt]);
  const recipes = useRecipeCells(h);
  const outOfDate = useMemo(
    () => new Set(recipes.cells.filter((cell) => cell.status === "out-of-date").map((cell) => cellAutomationId(cell, h, naming))),
    [recipes.cells, h, naming],
  );
  const [controls, retryControls] = useOwnControls(h.fetchedAt);
  const health = useHealthResults();

  const rows = useMemo(
    () =>
      automationRows(h, {
        handover: handover.rows,
        handoverLoading: handover.loading,
        outOfDate,
        controls,
        findings: health.report?.findings ?? null,
        changes,
      }),
    [h, handover, outOfDate, controls, health.report, changes],
  );

  const [query, setQuery] = useStoredValue("taxis:records:search:all-automations", "", (v): v is string => typeof v === "string");
  const [areas, setAreas] = useAreaFilter();
  const [whose, setWhose] = useStoredValue<Whose | "">("taxis:filters:whose", "", isWhose);
  const shown = filterRows(rows, query, areas, whose);
  const filtering = Boolean(query.trim() || areas.size || whose);
  const missing = [
    handover.error !== null && "what can go live",
    recipes.error !== null && "what Taxis made",
    controls === "failed" && "what yours control",
    health.error !== null && "Health results",
  ].filter(Boolean);
  const tryAgain = () => {
    setHandover((current) => ({ ...current, error: null, loading: true }));
    setAttempt((n) => n + 1);
    retryControls();
    void reload(true);
    if (health.error !== null) void health.refresh();
  };

  return (
    <>
      <PageHeader title="Automations" actions={<NewAutomation go={go} />} />
      {(handover.loading || (!recipes.installed && !recipes.error)) && (
        <p role="status" className="text-[13px] text-muted">
          Still checking what needs attention…
        </p>
      )}
      {missing.length > 0 && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-[13px] text-warn">
          Taxis couldn't read {missing.join(", ")}.
          <Button className="min-h-11" onClick={tryAgain}>
            Try again
          </Button>
        </p>
      )}
      <Toolbar label="Filter automations">
        <SearchField value={query} onChange={setQuery} placeholder="Find an automation" />
        <AreaMultiSelect areas={Object.values(h.areas)} selected={areas} onChange={setAreas} />
        <select
          aria-label="Whose"
          className="rounded-md border border-line bg-bg px-2 py-1.5 text-[13px]"
          value={whose}
          onChange={(e) => setWhose(e.target.value as Whose | "")}
        >
          <option value="">Anyone's</option>
          {Object.entries(WHOSE).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <Button tone="ghost" onClick={() => go({ page: "organize", type: "automations", id: null })}>
          Edit names and rooms
        </Button>
      </Toolbar>
      <FilterChips
        items={[
          ...(query ? [{ label: `Search: ${query}`, remove: () => setQuery("") }] : []),
          ...[...areas].map((id) => ({
            label: h.areas[id]?.name ?? (id || "No area"),
            remove: () => setAreas(new Set([...areas].filter((other) => other !== id))),
          })),
          ...(whose ? [{ label: WHOSE[whose], remove: () => setWhose("") }] : []),
        ]}
        clear={() => {
          setQuery("");
          setAreas(new Set());
          setWhose("");
        }}
      />
      {shown.length === 0 && <EmptyState title={rows.length ? "No automation matches" : "There are no automations yet"} />}
      {groupAutomations(shown).map((group) => {
        if (!group.rows.length) return null;
        const title = `${group.title} (${group.rows.length})`;
        const list = (
          <ul className="flex flex-col gap-2">
            {group.rows.map((row) => (
              <Row key={row.entityId} row={row} reading={controls === "loading"} go={go} />
            ))}
          </ul>
        );
        if (group.key === "off" && group.rows.length > 10)
          return (
            // Open while searching or filtering; otherwise as the viewer leaves it.
            <details key={group.key} open={startsClosed(group.key, group.rows.length, filtering) ? undefined : true}>
              <summary className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md">
                <h2 className="inline text-sm font-semibold">{title}</h2>
              </summary>
              <div className="pt-2">{list}</div>
            </details>
          );
        return (
          <Section key={group.key} id={`automations-${group.key}`} title={title}>
            {list}
          </Section>
        );
      })}
    </>
  );
}

const ACTIONS = { "go-live": "Review and go live", resolve: "Resolve", "hand-back": "Hand back" } as const;
const STATES = { on: "On", off: "Off", unknown: "Unknown" } as const;

function Row({ row, reading, go }: { row: AutomationRow; reading: boolean; go: (r: Route) => void }) {
  // Its place is kept while it is read, so that no row moves when it arrives.
  const does = row.does ?? (reading ? "Reading what it does…" : controlsText(row));
  return (
    <li>
      <Card tone={row.attention ? "warn" : undefined} className="relative flex flex-wrap items-center gap-3 hover:bg-sunken">
        <div className="min-w-[12rem] flex-1 wrap-anywhere">
          <h3 className="text-sm font-semibold">
            {/* Stretched over the card: the whole row opens the automation. */}
            <button
              type="button"
              className="text-left after:absolute after:inset-0"
              onClick={() => go({ page: "organize", type: "automations", id: row.entityId })}
            >
              {row.name}
            </button>
          </h3>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
            {row.group === "attention" && <Badge>{row.disabled ? "Disabled" : STATES[row.state]}</Badge>}
            <span>{row.room}</span>
            <span>{WHOSE[row.whose]}</span>
            {row.lastRun && <span>Last ran {ago(row.lastRun)}</span>}
          </p>
          {does && (
            // One line on a wide screen, two at most on a phone, where two are held while it is read.
            <p data-does className={`text-[13px] max-sm:line-clamp-2 sm:truncate ${reading ? "max-sm:min-h-[2lh]" : ""}`} title={does}>
              {does}
            </p>
          )}
          {row.disabled && row.group === "off" && <p className="text-xs text-muted">Disabled in Home Assistant</p>}
          {row.attention && <p className="text-[13px] text-warn">{row.attention}</p>}
          {row.waiting && (
            <p className="text-[13px]">
              A change is waiting.{" "}
              <button type="button" className="relative text-accent underline" onClick={() => go({ page: "changes" })}>
                See Changes
              </button>
            </p>
          )}
        </div>
        {row.action && (
          <Button
            className="relative min-h-11"
            aria-label={`${ACTIONS[row.action.kind]}: ${row.name}`}
            onClick={() => go({ page: "automations", tab: "live", controlId: row.action!.automationId })}
          >
            {ACTIONS[row.action.kind]}
          </Button>
        )}
      </Card>
    </li>
  );
}

const NEW: readonly { label: string; hint: string; route: Route }[] = [
  { label: "For a room", hint: "See what your rooms can do", route: GUIDE },
  { label: "In your own words", hint: "Say what should happen", route: DESCRIBE },
  { label: "For a button or remote", hint: "Choose what each press does", route: BUTTONS },
  { label: "For the whole house", hint: "Ready-made ones for the house", route: HOUSE_RECIPES },
];

function NewAutomation({ go }: { go: (r: Route) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);
  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        event.stopPropagation();
        setOpen(false);
        root.current?.querySelector("button")?.focus();
      }}
    >
      <Button tone="primary" className="min-h-11" aria-expanded={open} aria-controls="new-automation" onClick={() => setOpen(!open)}>
        <Plus className="size-4" aria-hidden />
        New automation
        <ChevronDown className="size-3" aria-hidden />
      </Button>
      <div
        id="new-automation"
        role="group"
        aria-label="New automation"
        hidden={!open}
        className="absolute right-0 top-full z-30 mt-1 w-64 max-w-[80vw] rounded-lg border border-line bg-surface p-1 shadow-lg"
      >
        {NEW.map(({ label, hint, route }) => (
          <button key={label} type="button" className="block min-h-11 w-full rounded-md px-2.5 py-1.5 text-left hover:bg-sunken" onClick={() => go(route)}>
            <span className="block text-[13px] font-medium">{label}</span>
            <span className="block text-xs text-muted">{hint}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
