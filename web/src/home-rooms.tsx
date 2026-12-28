import { ChevronDown, ChevronRight, ListChecks } from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { AreaReadiness } from "../../shared/guide.ts";
import type { RoomPossibilities } from "../../shared/room-possibilities.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { readHomeRoom } from "./home-room-memory.ts";
import { activeHomeRooms, homeRoomRows, roomWorkReason, type HomeRoomRow } from "./home-dashboard-data.ts";
import { toHash, type Route } from "./route.ts";
import { useTaxis } from "./state.tsx";
import { Button, EmptyState, SearchField } from "./ui.tsx";

const COUNTS = [
  { key: "has", title: "Has" },
  { key: "can", title: "Can have" },
  { key: "check", title: "Check" },
] as const;

const CELL = "h-[30px] border-t border-line px-2 py-0.5 max-lg:h-11 pointer-coarse:h-11";

// Every room on one line: what it has, can have and needs checking.
export function HomeRooms({
  h,
  go,
  areas,
  possibilities,
  counting,
  children,
}: {
  h: Hierarchy;
  go: (route: Route) => void;
  areas: readonly AreaReadiness[];
  possibilities: ReadonlyMap<string, RoomPossibilities>;
  // The counts are being read.
  counting: boolean;
  // Short lines about what could not be read.
  children?: ReactNode;
}) {
  const { changes } = useTaxis();
  const [lastRoomId] = useState(readHomeRoom);
  const [query, setQuery] = useState("");
  const [showEmpty, setShowEmpty] = useState(false);
  // Nothing moves when the counts arrive: until the first ones, rooms are not listed; a later read keeps the last ones.
  const settled = useRef<ReadonlyMap<string, RoomPossibilities> | null>(null);
  if (!counting) settled.current = possibilities;
  const counted = settled.current;
  const { rooms, empty } = useMemo(() => homeRoomRows(h, counted ?? new Map(), query), [h, counted, query]);
  const waiting = counted === null && !query.trim();
  const active = useMemo(() => activeHomeRooms(areas), [areas]);
  const resumeId = (lastRoomId && Object.hasOwn(h.areas, lastRoomId) ? lastRoomId : active[0]?.areaId) ?? null;
  const resume = resumeId ? h.areas[resumeId] : null;
  const resumeAssessment = areas.find(({ areaId }) => areaId === resumeId);
  const reason = (resumeAssessment && roomWorkReason(resumeAssessment)) ?? undefined;
  const hasRooms = h.counts.areas > 0;

  const row = ({ id, name, floor, counts }: HomeRoomRow) => (
    <tr key={id} onClick={() => go({ page: "guide", areaId: id })} className="cursor-pointer hover:bg-accent-soft">
      <td className={CELL}>
        <button type="button" className="w-full rounded text-left font-medium wrap-anywhere">
          {name}
          {floor && <span className="ml-1.5 text-xs font-normal text-muted">{floor}</span>}
        </button>
      </td>
      {COUNTS.map(({ key }) => (
        <td key={key} className={`${CELL} text-right tabular-nums`}>
          {counts &&
            (counts[key] ? (
              <span className={key === "can" ? "text-accent" : undefined}>{counts[key]}</span>
            ) : (
              <>
                <span className="text-muted" aria-hidden>
                  –
                </span>
                <span className="sr-only">0</span>
              </>
            ))}
        </td>
      ))}
    </tr>
  );

  return (
    <section aria-labelledby="home-rooms" className="flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-surface p-3">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 id="home-rooms" className="text-base font-semibold">
          Rooms
        </h2>
        <div className="ml-auto flex min-w-0 flex-wrap items-baseline justify-end gap-x-4 gap-y-1 text-[13px]">
          {changes.length > 0 && (
            <a href={toHash({ page: "changes" })} className="flex items-center gap-1 rounded font-medium text-warn hover:underline">
              <ListChecks className="size-3.5 shrink-0" aria-hidden />
              Review {changes.length} pending {changes.length === 1 ? "change" : "changes"}
            </a>
          )}
          {resume && (
            <a
              href={toHash({ page: "guide", areaId: resume.id })}
              title={reason}
              aria-describedby={reason ? "home-continue-reason" : undefined}
              className="rounded font-medium text-accent wrap-anywhere hover:underline"
            >
              Continue: {resume.name}
            </a>
          )}
          {resume && reason && (
            <span id="home-continue-reason" className="sr-only">
              {reason}
            </span>
          )}
        </div>
      </div>
      {children}
      {!hasRooms ? (
        <EmptyState action={<Button onClick={() => go({ page: "organize", type: "spaces", id: null })}>Manage floors and areas</Button>}>
          No rooms yet. Add an area to get started.
        </EmptyState>
      ) : (
        <>
          <div className="flex">
            <SearchField value={query} onChange={setQuery} placeholder="Find a room or floor" label="Search rooms" />
          </div>
          {query.trim() && (
            <p role="status" className={rooms.length ? "sr-only" : "text-xs text-muted"}>
              {rooms.length ? `${rooms.length} matching ${rooms.length === 1 ? "room" : "rooms"}` : "No rooms match your search."}
            </p>
          )}
          {rooms.length + empty.length > 0 && (
            <table aria-label="Rooms" className="w-full text-[13px]">
              <thead>
                <tr className="text-xs text-muted">
                  <th scope="col" className="px-2 py-1 text-left font-medium">
                    Room
                  </th>
                  {COUNTS.map(({ key, title }) => (
                    <th key={key} scope="col" className="w-px px-2 py-1 text-right font-medium whitespace-nowrap">
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {waiting &&
                  rooms.slice(0, 8).map(({ id }) => (
                    <tr key={id} aria-hidden>
                      <td className={CELL} colSpan={4}>
                        <span className="block h-3 w-32 rounded bg-sunken" />
                      </td>
                    </tr>
                  ))}
                {!waiting && rooms.map(row)}
                {empty.length > 0 && (
                  <tr>
                    <td colSpan={4} className="border-t border-line p-0">
                      <button
                        type="button"
                        aria-expanded={showEmpty}
                        onClick={() => setShowEmpty((value) => !value)}
                        className="flex h-[30px] w-full items-center gap-1.5 rounded px-2 text-left text-xs text-muted hover:text-fg max-lg:h-11 pointer-coarse:h-11"
                      >
                        {showEmpty ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
                        {empty.length} {empty.length === 1 ? "room" : "rooms"} with nothing to set up yet
                      </button>
                    </td>
                  </tr>
                )}
                {showEmpty && empty.map(row)}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}
