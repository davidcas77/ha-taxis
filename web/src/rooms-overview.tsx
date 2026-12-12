import { ChevronRight, DoorOpen, FileText } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { assessHouse, type RoomAutomationKey } from "../../shared/guide.ts";
import { ROOM_AUTOMATIONS } from "../../shared/guide-automations.ts";
import { buildHomeRoomReport } from "../../shared/home-room-report.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import { HomeRoomReportView } from "./home-room-report.tsx";
import { filterRoomGroups, ROOM_VIEWS, roomsOverview, type RoomOverview, type RoomView } from "./rooms-overview-data.ts";
import { useSettings, useTaxisData, type Route } from "./state.tsx";
import { Button, EmptyState, Field, inputClass, SearchField } from "./ui.tsx";

const queryKey = "taxis:rooms:search";
const locationKey = "taxis:rooms:return-location";
type RoomsMode = "rooms" | "report";

function rememberedView() {
  const fallback = {
    query: "",
    scroll: 0,
    emptyOpen: false,
    view: "all" as RoomView,
    outcome: "" as RoomAutomationKey | "",
    mode: "rooms" as RoomsMode,
  };
  try {
    const saved = JSON.parse(sessionStorage.getItem(locationKey) ?? "null");
    const view = ROOM_VIEWS.find(({ value }) => value === saved?.view)?.value ?? fallback.view;
    const outcome = ROOM_AUTOMATIONS.find(({ key }) => key === saved?.outcome)?.key ?? fallback.outcome;
    return {
      query: sessionStorage.getItem(queryKey) ?? "",
      scroll: typeof saved?.scroll === "number" && Number.isFinite(saved.scroll) ? saved.scroll : 0,
      emptyOpen: saved?.emptyOpen === true,
      mode: saved?.mode === "report" ? ("report" as const) : fallback.mode,
      view,
      outcome,
    };
  } catch {
    return fallback;
  }
}

function useRoomRead<T>(key: string | null, load: () => Promise<T>) {
  const pending = useRef<{ key: string; request: Promise<T> } | null>(null);
  const [response, setResponse] = useState<{ key: string; value: T } | null>(null);
  useEffect(() => {
    if (key === null) return;
    if (pending.current?.key !== key) pending.current = { key, request: load() };
    let active = true;
    void pending.current.request.then((value) => {
      if (active) setResponse({ key, value });
    });
    return () => {
      active = false;
    };
  }, [key, load]);
  return response?.key === key ? response.value : null;
}

function useRoomReads(h: Hierarchy, read: boolean) {
  const [guideAttempt, setGuideAttempt] = useState(0);
  const [recipeAttempt, setRecipeAttempt] = useState(0);
  const decisions = useRoomRead(read ? String(guideAttempt) : null, api.guide);
  const result = useRoomRead(read ? `${recipeAttempt}:${h.fetchedAt}` : null, api.recipesState);
  const installed = result?.ok && result.fetchedAt === h.fetchedAt ? result.installed : null;

  return {
    guide: decisions?.ok ? decisions.guide : null,
    guideFailed: decisions?.ok === false,
    readingGuide: !decisions,
    installed,
    readingRecipes: !result,
    recipesFailed: result?.ok === false,
    recipesUnverified: result?.ok === true && !installed,
    retryGuide: () => setGuideAttempt((value) => value + 1),
    retryRecipes: () => setRecipeAttempt((value) => value + 1),
  };
}

export function RoomsOverview({ h, go }: { h: Hierarchy; go: (route: Route) => void }) {
  const [location] = useState(rememberedView);
  const [query, setQuery] = useState(location.query);
  const [view, setView] = useState(location.view);
  const [outcome, setOutcome] = useState(location.outcome);
  const [emptyOpen, setEmptyOpen] = useState(location.emptyOpen);
  const [mode, setMode] = useState(location.mode);
  const list = useRef<HTMLDivElement>(null);
  const restore = useRef(location.scroll);
  const { inventory, naming, parameters, inventoryLoaded, namingLoaded, parametersLoaded } = useSettings();
  const { changes, loading, error } = useTaxisData();
  const hasRooms = Object.keys(h.areas).length > 0;
  const { guide, guideFailed, readingGuide, installed, readingRecipes, recipesFailed, recipesUnverified, retryGuide, retryRecipes } = useRoomReads(h, hasRooms);
  const settingsReady = inventoryLoaded && namingLoaded && parametersLoaded;
  const areas = useMemo(
    () => (settingsReady && guide && !readingRecipes ? assessHouse(h, inventory, naming, parameters, guide, installed, changes) : []),
    [h, settingsReady, guide, readingRecipes, inventory, naming, parameters, installed, changes],
  );
  const overview = useMemo(() => {
    const installedSettings = settingsReady ? { inventory, naming, parameters, installed } : null;
    return roomsOverview(h, installedSettings, areas, changes);
  }, [h, settingsReady, inventory, naming, parameters, installed, areas, changes]);
  const report = useMemo(
    () =>
      mode === "report" && hasRooms
        ? buildHomeRoomReport({
            h,
            inventory: settingsReady ? inventory : null,
            naming: settingsReady ? naming : null,
            parameters: settingsReady ? parameters : null,
            guide,
            installed,
            changes,
            assessments: areas,
          })
        : null,
    [mode, hasRooms, h, settingsReady, inventory, naming, parameters, guide, installed, changes, areas],
  );
  const rooms = useMemo(() => filterRoomGroups(h, query, overview, view, outcome), [h, query, overview, view, outcome]);
  const searching = query.trim().length > 0;
  const split = !searching && view === "all" && !outcome;
  const folded = (id: string) => {
    const room = overview.get(id);
    return room?.empty && !room.next.attention;
  };
  const filled = split ? rooms.map((group) => ({ ...group, rooms: group.rooms.filter(({ id }) => !folded(id)) })) : rooms;
  const empty = split ? rooms.map((group) => ({ ...group, rooms: group.rooms.filter(({ id }) => folded(id)) })) : [];
  const emptyCount = empty.reduce((sum, group) => sum + group.rooms.length, 0);
  const count = rooms.reduce((sum, group) => sum + group.rooms.length, 0);
  const total = overview.size;
  const attention = [...overview.values()].filter(({ next }) => next.attention).length;
  const blankFloors = split ? h.floors.filter(({ areaIds }) => areaIds.length === 0) : [];

  useLayoutEffect(() => {
    const page = list.current?.closest("main");
    if (!page || restore.current <= 0) return;
    if (page.scrollHeight - page.clientHeight >= restore.current || (!readingRecipes && (guide || guideFailed) && settingsReady)) {
      page.scrollTop = restore.current;
      restore.current = 0;
    }
  }, [overview, report, readingRecipes, guide, guideFailed, settingsReady]);

  useEffect(() => {
    try {
      sessionStorage.setItem(queryKey, query);
      sessionStorage.setItem(
        locationKey,
        JSON.stringify({ view, outcome, emptyOpen, mode, scroll: restore.current || list.current?.closest("main")?.scrollTop }),
      );
    } catch {
      // The room list works with or without session storage.
    }
  }, [query, view, outcome, emptyOpen, mode]);

  const openRoute = (route: Route) => {
    try {
      const scroll = list.current?.closest("main")?.scrollTop ?? 0;
      sessionStorage.setItem(locationKey, JSON.stringify({ view, outcome, emptyOpen, mode, scroll }));
    } catch {
      // Opening the room does not require session storage.
    }
    go(route);
  };
  const open = (id: string) => openRoute({ page: "guide", areaId: id });
  const switchMode = (next: RoomsMode) => {
    if (mode === next) return;
    restore.current = 0;
    list.current?.closest("main")?.scrollTo(0, 0);
    setMode(next);
  };

  if (!hasRooms)
    return (
      <EmptyState action={<Button onClick={() => go({ page: "organize", type: "spaces", id: null })}>Manage floors and areas</Button>}>
        No rooms yet. Add an area to get started.
      </EmptyState>
    );

  const incomplete = !settingsReady || !guide || readingRecipes;
  return (
    <div ref={list} className="flex min-w-0 flex-col gap-3">
      <div role="group" aria-label="Rooms view" className="flex flex-wrap gap-1 border-b border-line pb-2">
        <RoomModeButton active={mode === "rooms"} onClick={() => switchMode("rooms")} icon={DoorOpen}>
          Room by room
        </RoomModeButton>
        <RoomModeButton active={mode === "report"} onClick={() => switchMode("report")} icon={FileText}>
          Whole home
        </RoomModeButton>
      </div>
      {report ? (
        <HomeRoomReportView
          h={h}
          report={report}
          read={{ loading, stale: Boolean(error), settingsReady, readingGuide, guideFailed, readingRecipes, recipesFailed, recipesUnverified }}
          areaChanges={changes.some(({ kind }) => kind === "area")}
          openRoute={openRoute}
          retryGuide={retryGuide}
          retryRecipes={retryRecipes}
        />
      ) : (
        <>
          <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.3fr)]">
            <div className="col-span-2 min-w-0 pb-0.5 sm:col-span-1">
              <SearchField value={query} onChange={setQuery} placeholder="Search by room or floor" label="Search rooms" />
            </div>
            <Field label="Room status" htmlFor="rooms-status">
              <select id="rooms-status" className={`${inputClass} min-h-9`} value={view} onChange={(event) => setView(event.target.value as RoomView)}>
                {ROOM_VIEWS.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Automation outcome" htmlFor="rooms-outcome">
              <select
                id="rooms-outcome"
                className={`${inputClass} min-h-9`}
                value={outcome}
                onChange={(event) => setOutcome(event.target.value as RoomAutomationKey | "")}
              >
                <option value="">All outcomes</option>
                {ROOM_AUTOMATIONS.map(({ key, label }) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <p role="status" className="text-xs text-muted">
            {split
              ? `${total.toLocaleString()} ${total === 1 ? "room" : "rooms"}${attention ? ` · ${attention.toLocaleString()} need attention` : ""}`
              : count
                ? `${count.toLocaleString()} matching ${count === 1 ? "room" : "rooms"}`
                : outcome && incomplete
                  ? "Outcome details are still incomplete."
                  : searching && view === "all" && !outcome
                    ? "No rooms match your search."
                    : "No rooms match these filters."}
          </p>
          {incomplete && !guideFailed && (
            <p className="text-xs text-muted" role="status">
              Reading saved equipment settings and automation status. You can already open a room.
            </p>
          )}
          {guideFailed && <ReadNotice message="Saved room decisions could not be read." label="Retry reading room decisions" retry={retryGuide} />}
          {recipesFailed && (
            <ReadNotice message="Automation installation could not be read." label="Retry reading automation installation" retry={retryRecipes} />
          )}
          {recipesUnverified && (
            <ReadNotice
              message="Automation installation could not be matched to this Home Assistant read."
              label="Retry reading automation installation"
              retry={retryRecipes}
            />
          )}
          {outcome === "motion_lights" && (
            <p className="text-xs text-muted">
              Open a room to check rules that target individual lights. The overview includes references to its Taxis light group.
            </p>
          )}
          <OverviewGroups groups={filled} overview={overview} outcome={outcome} open={open} />
          {emptyCount > 0 && (
            <details open={emptyOpen} onToggle={(event) => setEmptyOpen(event.currentTarget.open)} className="rounded-lg border border-line bg-surface">
              <summary className="cursor-pointer rounded-lg px-3 py-2.5 text-sm font-medium hover:bg-sunken">Empty areas ({emptyCount})</summary>
              <div className="border-t border-line p-3">
                <p className="mb-3 text-xs text-muted">No devices or entities are assigned in these areas.</p>
                <OverviewGroups groups={empty} overview={overview} outcome="" open={open} />
              </div>
            </details>
          )}
          {blankFloors.length > 0 && (
            <details className="rounded-lg border border-line bg-surface">
              <summary className="cursor-pointer rounded-lg px-3 py-2.5 text-sm font-medium hover:bg-sunken">
                Floors with no areas ({blankFloors.length})
              </summary>
              <ul className="space-y-1 border-t border-line px-3 py-2 text-xs text-muted">
                {blankFloors.map(({ id, name }) => (
                  <li className="wrap-anywhere" key={id}>
                    {name}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </div>
  );
}

function RoomModeButton({ active, icon: Icon, onClick, children }: { active: boolean; icon: typeof DoorOpen; onClick: () => void; children: string }) {
  return (
    <Button
      tone="ghost"
      aria-pressed={active}
      onClick={onClick}
      className={`min-h-9 ${active ? "bg-accent-soft font-medium text-accent hover:bg-accent-soft" : "text-muted"}`}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {children}
    </Button>
  );
}

function ReadNotice({ message, label, retry }: { message: string; label: string; retry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
      <p className="flex-1">{message}</p>
      <Button onClick={retry} aria-label={label}>
        Retry
      </Button>
    </div>
  );
}

function OverviewGroups({
  groups,
  overview,
  outcome,
  open,
}: {
  groups: ReturnType<typeof filterRoomGroups>;
  overview: ReadonlyMap<string, RoomOverview>;
  outcome: RoomAutomationKey | "";
  open: (id: string) => void;
}) {
  const visible = groups.filter((group) => group.rooms.length > 0);
  if (!visible.length) return null;
  return (
    <div className="grid items-start gap-3 lg:grid-cols-2">
      {visible.map((group) => (
        <section key={group.id ?? ""} aria-label={group.name} className="min-w-0 rounded-lg border border-line bg-surface">
          <h2 className="wrap-anywhere border-b border-line px-3 py-2 text-xs font-semibold">{group.name}</h2>
          <ul className="divide-y divide-line">
            {group.rooms.map((room) => {
              const info = overview.get(room.id)!;
              const finding = outcome ? info.outcomes.get(outcome)! : info.next;
              return (
                <li key={room.id}>
                  <button
                    type="button"
                    onClick={() => open(room.id)}
                    className="flex min-h-11 w-full items-start gap-2 px-3 py-2.5 text-left hover:bg-accent-soft focus-visible:outline-offset-[-2px]"
                  >
                    <DoorOpen className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
                    <span className="grid min-w-0 flex-1 gap-0.5 wrap-anywhere">
                      <span className="text-sm font-semibold">{room.name}</span>
                      <span className={`text-xs font-medium ${finding.attention ? "text-warn" : "text-fg"}`}>{finding.title}</span>
                      {finding.detail && <span className="text-xs text-muted">{finding.detail}</span>}
                      {info.equipment && <span className="text-xs text-muted">{info.equipment}</span>}
                    </span>
                    <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
