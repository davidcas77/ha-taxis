import { ArrowRight, ChevronRight, DoorOpen } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { GUIDE_STAGES, type AreaReadiness } from "../../shared/guide.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { currentRoomWork, groupHomeRooms, isEmptyRoom } from "./home-dashboard-data.ts";
import type { Route } from "./state.tsx";
import { Button, EmptyState, SearchField } from "./ui.tsx";

export function roomStage(area: AreaReadiness): string {
  const work = currentRoomWork(area);
  if (work) return GUIDE_STAGES[work.stage];
  if (area.automations.some((automation) => automation.selected && automation.testCurrent)) return "Automation tested";
  return "Choose an automation";
}

const queryKey = "taxis:rooms:search";
const locationKey = "taxis:rooms:return-location";
function rememberedQuery(): string {
  try {
    return sessionStorage.getItem(queryKey) ?? "";
  } catch {
    return "";
  }
}

function rememberedLocation(): { scroll: number; emptyOpen: boolean } | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(locationKey) ?? "null");
    return typeof saved?.scroll === "number" && Number.isFinite(saved.scroll) ? { scroll: saved.scroll, emptyOpen: saved.emptyOpen === true } : null;
  } catch {
    return null;
  }
}

export function RoomChooser({
  h,
  go,
  areas,
  compact = false,
}: {
  h: Hierarchy;
  go: (route: Route) => void;
  areas?: readonly AreaReadiness[];
  compact?: boolean;
}) {
  const [query, setQuery] = useState(() => (compact ? "" : rememberedQuery()));
  const [location] = useState(() => (compact ? null : rememberedLocation()));
  const list = useRef<HTMLDivElement>(null);
  const emptyList = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    const page = list.current?.closest("main");
    if (page && location) page.scrollTop = location.scroll;
  }, [location]);
  const openRoom = (route: Route) => {
    const page = list.current?.closest("main");
    if (!compact && page) {
      try {
        sessionStorage.setItem(locationKey, JSON.stringify({ scroll: page.scrollTop, emptyOpen: emptyList.current?.open === true }));
      } catch {
        // Opening a room does not require session storage.
      }
    }
    go(route);
  };
  const updateQuery = (value: string) => {
    setQuery(value);
    if (compact) return;
    try {
      sessionStorage.setItem(queryKey, value);
    } catch {
      // The current search works with or without session storage.
    }
  };
  const groups = useMemo(() => groupHomeRooms(h, query), [h, query]);
  const assessment = useMemo(() => new Map(areas?.map((area) => [area.areaId, area])), [areas]);
  const hasRooms = h.counts.areas > 0;
  const searching = query.trim().length > 0;
  const count = groups.reduce((sum, group) => sum + group.rooms.length, 0);
  const split = !searching && !compact;
  const active = split ? groups.map((group) => ({ ...group, rooms: group.rooms.filter((room) => !isEmptyRoom(room)) })) : groups;
  const empty = split ? groups.map((group) => ({ ...group, rooms: group.rooms.filter(isEmptyRoom) })) : [];
  const emptyCount = empty.reduce((sum, group) => sum + group.rooms.length, 0);
  if (!hasRooms)
    return (
      <EmptyState action={<Button onClick={() => go({ page: "organize", type: "spaces", id: null })}>Manage floors and areas</Button>}>
        No rooms yet. Add an area to get started.
      </EmptyState>
    );

  return (
    <div ref={list} className="flex min-w-0 flex-col gap-2.5">
      <SearchField value={query} onChange={updateQuery} placeholder="Search by room or floor" label="Search rooms" />
      {searching && (
        <p role="status" className="text-xs text-muted">
          {count === 0 ? "No rooms match your search." : `${count} matching ${count === 1 ? "room" : "rooms"}`}
        </p>
      )}
      {(!compact || searching) && count > 0 && <RoomGroups groups={active} h={h} go={openRoom} assessment={assessment} compact={compact} />}
      {emptyCount > 0 && (
        <details ref={emptyList} open={location?.emptyOpen} className="rounded-lg border border-line bg-surface">
          <summary className="cursor-pointer rounded-lg px-3 py-2.5 text-sm font-medium hover:bg-sunken">Empty areas ({emptyCount})</summary>
          <div className="border-t border-line p-3">
            <p className="mb-3 text-xs text-muted">No devices or entities are assigned to these areas. Open any room to review its setup.</p>
            <RoomGroups groups={empty} h={h} go={openRoom} assessment={assessment} compact={false} />
          </div>
        </details>
      )}
      {compact && (
        <Button tone="primary" className="min-h-10 self-start" onClick={() => go({ page: "rooms" })}>
          Choose a room <ArrowRight className="size-4" aria-hidden />
        </Button>
      )}
    </div>
  );
}

function RoomGroups({
  groups,
  h,
  go,
  assessment,
  compact,
}: {
  groups: ReturnType<typeof groupHomeRooms>;
  h: Hierarchy;
  go: (route: Route) => void;
  assessment: ReadonlyMap<string, AreaReadiness>;
  compact: boolean;
}) {
  const Heading = compact ? "h3" : "h2";
  const visible = groups.filter((group) => group.rooms.length > 0);
  if (visible.length === 0) return null;
  return (
    <div className={compact ? "max-h-52 overflow-y-auto overscroll-contain rounded-md border border-line bg-surface" : "columns-1 gap-3 lg:columns-2"}>
      {visible.map((group) => (
        <section
          key={group.id ?? ""}
          aria-label={group.name}
          className={compact ? "" : "mb-3 min-w-0 break-inside-avoid rounded-lg border border-line bg-surface"}
        >
          <Heading className={`break-words border-b border-line px-3 py-2 text-xs font-semibold ${compact ? "bg-sunken text-muted" : "text-fg"}`}>
            {group.name}
          </Heading>
          <ul className="divide-y divide-line">
            {group.rooms.map((room) => {
              const ready = assessment.get(room.id);
              const active = room.entityIds.filter((id) => !h.entities[id]?.disabled && Object.hasOwn(h.entities, id)).length;
              const deviceCount = room.deviceIds.length;
              return (
                <li key={room.id}>
                  <button
                    type="button"
                    onClick={() => go({ page: "guide", areaId: room.id })}
                    className="flex min-h-11 w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent-soft focus-visible:outline-offset-[-2px]"
                  >
                    <DoorOpen className="size-4 shrink-0 text-muted" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-[13px] font-medium">{room.name}</span>
                      <span className="block text-xs text-muted">
                        {isEmptyRoom(room)
                          ? "No devices or entities assigned"
                          : ready
                            ? roomStage(ready)
                            : `${deviceCount.toLocaleString()} ${deviceCount === 1 ? "device" : "devices"} · ${active.toLocaleString()} active ${active === 1 ? "entity" : "entities"}`}
                      </span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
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
