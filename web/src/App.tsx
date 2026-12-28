import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Cpu,
  FolderTree,
  GitPullRequestArrow,
  HeartPulse,
  House,
  Layers,
  LayoutGrid,
  List,
  Loader2,
  MapPin,
  MousePointerClick,
  PenLine,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Wrench,
  Workflow,
  Rocket,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { AskTaxis } from "./assistant-launcher.tsx";
import { deferredView } from "./deferred-view.tsx";
import { HealthProvider, useHealthCounts } from "./health-provider.tsx";
import { rememberHomeRoom } from "./home-room-memory.ts";
import { AREAS_HOME, BUTTONS, CONTROL, DESCRIBE, GO_LIVE, GUIDE, RECIPES, ROOMS, SETTINGS, toHash } from "./route.ts";
import type { Filters } from "./spaces.tsx";
import { useStoredFlag } from "./storage.ts";
import { TaxisProvider, useNotices, useRoute, useTaxis, type Route, type Selection } from "./state.tsx";
import { Button, Page, PageHeader } from "./ui.tsx";

const AreasPage = deferredView("Areas", async () => (await import("./areas-page.tsx")).AreasPage);
const AutomationsPage = deferredView("Automations", async () => (await import("./automations.tsx")).AutomationsPage);
const ControlPage = deferredView("Control", async () => (await import("./control-page.tsx")).ControlPage);
const ChangesPage = deferredView("Changes", async () => (await import("./changes.tsx")).ChangesPage);
const FloorPlanPanel = deferredView("the floor plan", async () => (await import("./floor-plan.tsx")).FloorPlanPanel);
const GuidePage = deferredView("the guide", async () => (await import("./guide.tsx")).GuidePage);
const HealthPage = deferredView("Health", async () => (await import("./health.tsx")).HealthPage);
const OrganizePage = deferredView("Organize", async () => (await import("./organize.tsx")).OrganizePage);
const ParametersPage = deferredView("Parameters", async () => (await import("./parameters.tsx")).ParametersPage);
const RoomsOverview = deferredView("rooms", async () => (await import("./rooms-overview.tsx")).RoomsOverview);
const SettingsPage = deferredView("Settings", async () => (await import("./settings-page.tsx")).SettingsPage);

export function App() {
  return (
    <TaxisProvider>
      <HealthProvider>
        <Shell />
      </HealthProvider>
    </TaxisProvider>
  );
}

const iconClass = "size-4 shrink-0";

function Shell() {
  const { hierarchy, liveHierarchy, changes, loading, error, reload } = useTaxis();
  const [route, go] = useRoute();
  const [query, setQuery] = useState("");
  const [asking, setAsking] = useState(false);
  // Kept in this browser, like the folded floors.
  const [maintenance, setMaintenance] = useStoredFlag("taxis:tree:show-maintenance");
  const [disabled, setDisabled] = useStoredFlag("taxis:tree:show-disabled");
  const [showEmpty, setShowEmpty] = useStoredFlag("taxis:tree:show-empty", true);
  const filters = useMemo<Filters>(() => ({ maintenance, disabled }), [maintenance, disabled]);
  const { page } = route;
  const buttonsOpen = page === "automations" && route.tab === "buttons";
  const roomId = page === "guide" ? route.areaId : null;
  const [roomContext, setRoomContext] = useState(roomId);
  const [floorPlanRoom, setFloorPlanRoom] = useState<string | null>(null);
  const [floorPlanOpened, setFloorPlanOpened] = useState(false);
  const [jumpToPlan, setJumpToPlan] = useState(false);
  const selectedArea = page === "guide" ? roomId : page === "areas" && route.sel.kind === "area" ? route.sel.id : null;
  const returnToPlan = Boolean(floorPlanRoom && selectedArea === floorPlanRoom);
  const showFloorPlan = () => {
    if (page !== "rooms") {
      go(ROOMS);
      if (window.location.hash !== toHash(ROOMS)) return;
    }
    setFloorPlanOpened(true);
    setJumpToPlan(true);
  };
  const openFromFloorPlan = (destination: Route) => {
    setFloorPlanRoom(
      destination.page === "guide" ? destination.areaId : destination.page === "areas" && destination.sel.kind === "area" ? destination.sel.id : null,
    );
    go(destination);
  };
  useEffect(() => {
    if (page !== "rooms" && !returnToPlan) setFloorPlanRoom(null);
  }, [page, returnToPlan]);
  const focusFloorPlan = useCallback(
    (floorPlan: HTMLElement | null) => {
      if (!floorPlan || page !== "rooms" || !jumpToPlan) return;
      floorPlan.focus({ preventScroll: true });
      floorPlan.scrollIntoView({ block: "start" });
      setJumpToPlan(false);
    },
    [page, jumpToPlan],
  );
  const roomExists = roomId !== null && Boolean(hierarchy?.areas[roomId]);
  useEffect(() => {
    if (page === "guide" || page === "rooms") setRoomContext(roomId);
  }, [page, roomId]);
  useEffect(() => {
    if (roomId && roomExists) rememberHomeRoom(roomId);
  }, [roomExists, roomId]);
  const returnRoom = page !== "guide" && page !== "rooms" && page !== "control" && roomContext ? hierarchy?.areas[roomContext] : undefined;

  // Picking a space ends a search, so the right pane shows what was picked.
  const select = useCallback(
    (s: Selection) => {
      setQuery("");
      go({ page: "areas", sel: s, tab: "overview" });
    },
    [go],
  );

  return (
    <div className="flex h-full min-w-0 flex-col">
      <header className="shrink-0 border-b border-line bg-surface">
        <div className="grid min-w-0 grid-cols-[1fr_auto_auto] items-center gap-x-2 px-3 pt-1.5 md:grid-cols-[auto_minmax(0,1fr)_auto_auto] md:px-4 md:py-1.5">
          <a href={toHash(CONTROL)} className="flex min-h-10 items-center gap-1.5 justify-self-start rounded-md sm:min-h-8">
            <Layers className="size-5 text-accent" aria-hidden />
            <span className="text-base font-semibold tracking-tight">Taxis</span>
          </a>
          <nav aria-label="Pages" className="contents">
            <div className="col-span-3 col-start-1 row-start-2 grid min-w-0 grid-cols-[repeat(4,auto)] items-center justify-start gap-x-0.5 sm:grid-cols-[repeat(5,auto)] md:col-span-1 md:col-start-2 md:row-start-1 md:gap-x-1 xl:flex">
              <NavButton active={page === "control"} onClick={() => go(CONTROL)}>
                <LayoutGrid className={`${iconClass} hidden sm:block`} aria-hidden />
                Control
              </NavButton>
              <NavButton active={page === "guide" && !roomId} onClick={() => go(GUIDE)}>
                <House className={`${iconClass} hidden sm:block`} aria-hidden />
                Overview
              </NavButton>
              <NavButton wide active={page === "rooms" || Boolean(roomId)} onClick={() => go(ROOMS)}>
                <MapPin className={`${iconClass} hidden sm:block`} aria-hidden />
                Rooms
              </NavButton>
              <NavButton active={page === "organize" && route.type === "automations"} onClick={() => go({ page: "organize", type: "automations", id: null })}>
                <Workflow className={`${iconClass} hidden sm:block`} aria-hidden />
                Automations
              </NavButton>
              <NavButton active={page === "changes"} onClick={() => go({ page: "changes" })}>
                <GitPullRequestArrow className={`${iconClass} hidden sm:block`} aria-hidden />
                Changes
                {changes.length > 0 && <Count tone="warn">{changes.length}</Count>}
              </NavButton>
              <NavButton
                wide
                compact
                active={page === "organize" && route.type === "devices"}
                onClick={() => go({ page: "organize", type: "devices", id: null })}
              >
                <Cpu className={`${iconClass} hidden sm:block`} aria-hidden />
                Devices
              </NavButton>
              <NavButton
                wide
                compact
                active={page === "organize" && route.type === "entities"}
                onClick={() => go({ page: "organize", type: "entities", id: null })}
              >
                <List className={`${iconClass} hidden sm:block`} aria-hidden />
                Entities
              </NavButton>
              <NavButton wide compact active={buttonsOpen} onClick={() => go(buttonsOpen ? route : BUTTONS)}>
                <MousePointerClick className={`${iconClass} hidden sm:block`} aria-hidden />
                Buttons
              </NavButton>
              <NavButton
                wide
                compact
                active={page === "organize" && route.type === "helpers"}
                onClick={() => go({ page: "organize", type: "helpers", id: null })}
              >
                <SlidersHorizontal className={`${iconClass} hidden sm:block`} aria-hidden />
                Helpers
              </NavButton>
            </div>
            <div className="col-start-2 row-start-1 flex shrink-0 items-center gap-x-0.5 md:col-start-3 md:gap-x-1">
              <ToolsNavigation route={route} go={go} ask={page === "control" ? () => setAsking(true) : undefined} />
              <NavButton active={page === "settings"} onClick={() => go(page === "settings" ? route : SETTINGS)} label="Settings">
                <Settings className={iconClass} aria-hidden />
              </NavButton>
            </div>
          </nav>
          <button
            type="button"
            onClick={() => void reload(true)}
            disabled={loading}
            aria-label="Refresh"
            title="Read Home Assistant again"
            className="col-start-3 row-start-1 inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line px-2 py-1 text-[13px] hover:bg-sunken disabled:opacity-60 md:col-start-4"
          >
            {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <RefreshCw className="size-4" aria-hidden />}
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </header>

      {(returnRoom || returnToPlan) && (
        <div className="flex shrink-0 flex-wrap gap-x-4 border-b border-line bg-surface px-3 md:px-4">
          {returnRoom && (
            <button
              type="button"
              className="inline-flex max-w-full items-center gap-1.5 rounded-md py-2 text-[13px] font-medium text-accent hover:underline"
              onClick={() => go({ page: "guide", areaId: returnRoom.id })}
            >
              <ArrowLeft className={iconClass} aria-hidden />
              <span className="truncate">Back to {returnRoom.name}</span>
            </button>
          )}
          {returnToPlan && (
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-md py-2 text-[13px] font-medium text-accent hover:underline"
              onClick={showFloorPlan}
            >
              <ArrowLeft className={iconClass} aria-hidden />
              Back to floor plan
            </button>
          )}
        </div>
      )}

      {changes.length > 0 && route.page !== "changes" && route.page !== "control" && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-warn-soft px-4 py-1.5 text-[13px] text-warn">
          You're seeing the house with {changes.length} change{changes.length === 1 ? "" : "s"} that aren't in Home Assistant yet.
          <button type="button" className="font-medium underline" onClick={() => go({ page: "changes" })}>
            Review and apply
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="flex items-start gap-2 border-b border-line bg-warn-soft px-4 py-2.5 text-[13px] text-warn">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            Couldn't read Home Assistant. {error}
            {hierarchy && " Showing the last successful read."}
          </span>
        </div>
      )}

      <NoticeBanner />

      {route.page === "settings" ? (
        <SettingsPage h={hierarchy} tab={route.tab} focus={route.focus} go={go} />
      ) : !hierarchy ? (
        <div className="flex flex-1 items-center justify-center gap-2 px-4 text-center text-muted">
          {loading ? (
            <>
              <Loader2 className="size-4 animate-spin" aria-hidden /> Reading your floors, areas, devices and entities…
            </>
          ) : (
            "Nothing to show yet. Fix the problem above, then refresh."
          )}
        </div>
      ) : route.page === "control" ? (
        <ControlPage h={liveHierarchy ?? hierarchy} areaId={route.areaId} />
      ) : route.page === "guide" ? (
        <GuidePage h={hierarchy} areaId={route.areaId} go={go} />
      ) : route.page === "rooms" ? null : route.page === "organize" ? (
        <OrganizePage h={hierarchy} type={route.type} id={route.id} go={go} />
      ) : route.page === "automations" ? (
        <AutomationsPage h={hierarchy} tab={route.tab} controlId={route.controlId} go={go} />
      ) : route.page === "parameters" ? (
        <ParametersPage h={hierarchy} tab={route.tab} go={go} />
      ) : route.page === "health" ? (
        <HealthPage key={route.check} h={hierarchy} go={go} initialCheck={route.check} />
      ) : route.page === "changes" ? (
        <ChangesPage h={hierarchy} />
      ) : (
        <AreasPage
          h={hierarchy}
          sel={route.sel}
          tab={route.tab}
          go={go}
          select={select}
          query={query}
          setQuery={setQuery}
          filters={filters}
          setMaintenance={setMaintenance}
          setDisabled={setDisabled}
          showEmpty={showEmpty}
          setShowEmpty={setShowEmpty}
        />
      )}
      {hierarchy && (page === "rooms" || floorPlanOpened) && (
        <div className={page === "rooms" ? "contents" : "hidden"}>
          <Page width="4xl">
            <PageHeader
              title="Rooms"
              icon={<MapPin className="size-5 text-accent" aria-hidden />}
              actions={<Button onClick={showFloorPlan}>Floor plan</Button>}
            />
            {page === "rooms" && <RoomsOverview h={hierarchy} go={go} />}
            {floorPlanOpened && <FloorPlanPanel h={hierarchy} go={openFromFloorPlan} showing={page === "rooms"} sectionRef={focusFloorPlan} />}
          </Page>
        </div>
      )}
      <AskTaxis route={route} h={hierarchy} go={go} open={asking} setOpen={setAsking} />
    </div>
  );
}

// A short-lived message under the header. It reads the notice by itself, so a
// toast does not make the rest of the shell draw again.
function NoticeBanner() {
  const { notice } = useNotices();
  if (!notice) return null;
  return (
    <div
      role="status"
      className={`flex items-center gap-2 border-b border-line px-4 py-1.5 text-[13px] ${notice.tone === "error" ? "bg-danger-soft text-danger" : "bg-accent-soft text-accent"}`}
    >
      {notice.tone === "ok" ? <CheckCircle2 className="size-4" aria-hidden /> : <AlertTriangle className="size-4" aria-hidden />}
      {notice.text}
    </div>
  );
}

function Count({ tone, children }: { tone: "warn" | "danger"; children: ReactNode }) {
  return (
    <span className={`rounded-full px-1.5 text-[11px] font-semibold text-[var(--bg)] tabular-nums ${tone === "danger" ? "bg-danger" : "bg-warn"}`}>
      {children}
    </span>
  );
}

const TOOLS = [
  { label: "Areas", icon: MapPin, route: AREAS_HOME },
  { label: "Organize", icon: FolderTree, route: { page: "organize", type: "labels", id: null } },
  { label: "Recipes", icon: Workflow, route: RECIPES },
  { label: "Go live", icon: Rocket, route: GO_LIVE },
  { label: "Describe", icon: PenLine, route: DESCRIBE },
  { label: "Parameters", icon: SlidersHorizontal, route: { page: "parameters", tab: "capabilities" } },
  { label: "Health", icon: HeartPulse, route: { page: "health" } },
] satisfies { label: string; icon: typeof MapPin; route: Route }[];

// What the header has no room for on a phone.
const PHONE_TOOLS = [
  { label: "Rooms", icon: MapPin, route: ROOMS },
  { label: "Devices", icon: Cpu, route: { page: "organize", type: "devices", id: null } },
  { label: "Entities", icon: List, route: { page: "organize", type: "entities", id: null } },
  { label: "Buttons", icon: MousePointerClick, route: BUTTONS },
  { label: "Helpers", icon: SlidersHorizontal, route: { page: "organize", type: "helpers", id: null } },
] satisfies { label: string; icon: typeof MapPin; route: Route }[];

const navButtonClass = "shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[13px] sm:gap-1.5 sm:px-2.5";

function navButtonTone(active: boolean) {
  return active ? "bg-accent-soft font-medium text-accent" : "text-muted hover:bg-sunken hover:text-fg";
}

function ToolsNavigation({ route, go, ask }: { route: Route; go: (route: Route) => void; ask?: () => void }) {
  const [open, setOpen] = useState(false);
  const disclosure = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const health = useHealthCounts();
  const healthCount = health?.error || health?.warning || 0;
  const healthTone = health?.error ? "danger" : "warn";
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!disclosure.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  const isActive = (target: Route) => {
    if (target.page === "rooms" && route.page === "guide") return route.areaId !== null;
    if (route.page !== target.page) return false;
    if (route.page === "automations") return target.page === "automations" && route.tab === target.tab;
    if (route.page === "organize" && target.page === "organize") {
      return target.type === "labels" ? !["devices", "entities", "automations", "helpers"].includes(route.type) : route.type === target.type;
    }
    return true;
  };
  const closeAndFocus = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div
      ref={disclosure}
      className="relative"
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.stopPropagation();
          closeAndFocus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls="tools-navigation"
        onClick={() => setOpen(!open)}
        className={`inline-flex min-h-10 sm:min-h-8 ${navButtonClass} ${navButtonTone(open || TOOLS.some((tool) => isActive(tool.route)))} ${PHONE_TOOLS.some((tool) => isActive(tool.route)) ? "max-sm:bg-accent-soft max-sm:font-medium max-sm:text-accent" : ""}`}
      >
        <Wrench className={`${iconClass} hidden sm:block`} aria-hidden />
        Tools
        {healthCount > 0 && <span className={`size-1.5 rounded-full ${healthTone === "danger" ? "bg-danger" : "bg-warn"}`} aria-hidden />}
        <ChevronDown className="size-3" aria-hidden />
      </button>
      <div
        id="tools-navigation"
        role="group"
        aria-label="Tools pages"
        hidden={!open}
        className="absolute right-0 top-full z-30 mt-1 max-h-[75dvh] w-48 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-lg"
      >
        {ask && (
          <button
            type="button"
            onClick={() => {
              closeAndFocus();
              ask();
            }}
            className={`flex min-h-10 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] sm:hidden ${navButtonTone(false)}`}
          >
            <Sparkles className={iconClass} aria-hidden />
            Ask Taxis
          </button>
        )}
        {[...PHONE_TOOLS.map((tool) => ({ ...tool, phone: true })), ...TOOLS.map((tool) => ({ ...tool, phone: false }))].map(
          ({ label, icon: Icon, route: target, phone }) => {
            const active = isActive(target);
            return (
              <button
                key={label}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  closeAndFocus();
                  go(active && target.page !== "health" && target.page !== "rooms" ? route : target);
                }}
                className={`${phone ? "flex sm:hidden" : "flex"} min-h-10 w-full items-center gap-2 rounded-md px-2.5 text-left text-[13px] ${navButtonTone(active)}`}
              >
                <Icon className={iconClass} aria-hidden />
                {label}
                {target.page === "health" && healthCount > 0 && <Count tone={healthTone}>{healthCount}</Count>}
              </button>
            );
          },
        )}
      </div>
    </div>
  );
}

function NavButton({
  active,
  onClick,
  label,
  children,
  compact = false,
  wide = false,
}: {
  active: boolean;
  onClick: () => void;
  label?: string;
  children: ReactNode;
  compact?: boolean;
  // Under the sm breakpoint it is in the Tools menu instead.
  wide?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      aria-label={label}
      title={label}
      className={`${wide ? "hidden sm:inline-flex" : "inline-flex"} ${compact ? "min-h-8" : "min-h-10 sm:min-h-8"} ${navButtonClass} ${navButtonTone(active)}`}
    >
      {children}
    </button>
  );
}
