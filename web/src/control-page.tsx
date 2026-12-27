import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { suggestedThings } from "../../shared/area-suggestion.ts";
import { buildPanel, SECTION, type Panel } from "../../shared/panel.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import { Favourites } from "./control/favourites.tsx";
import { asking, createAct, favourites, message, PanelContext, useLiveStream, usePanel } from "./control/hooks.ts";
import { House } from "./control/house.tsx";
import { LiveStatus } from "./control/live-status.tsx";
import { Blocks, Press, tileGrid } from "./control/parts.tsx";
import { RoomCard } from "./control/room-card.tsx";
import { BackToControl, kindBlocks, RoomPage } from "./control/room-page.tsx";
import { SearchBox, SearchResults } from "./control/search.tsx";
import { useTaxis } from "./state.tsx";
import { pageMainClass } from "./ui.tsx";

// The control panel (docs/design/control-panel.md): the home, live, built from
// what Taxis already knows. #control, and #control/<area> for one room.

export function ControlPage({ h, areaId }: { h: Hierarchy; areaId: string | null }) {
  const { inventory, inventoryLoaded, naming, namingLoaded, parameters, parametersLoaded } = useTaxis();
  useLiveStream();
  useEffect(() => void favourites.load(), []);
  const starred = useSyncExternalStore(favourites.view.subscribe, favourites.view.get);
  // What the user's automations control: asked once per read,
  // behind the drawn panel. Unanswered or failed, nothing is said about it.
  const [controls, setControls] = useState<Record<string, string[]> | null>(null);
  useEffect(() => {
    let current = true;
    void api.recipesControls().then((answer) => {
      if (current && answer.ok && answer.controls) setControls(answer.controls);
    });
    return () => void (current = false);
  }, [h.fetchedAt]);
  const ready = inventoryLoaded && namingLoaded && parametersLoaded;
  const panel = useMemo(
    () => (ready ? buildPanel(h, inventory, naming, parameters, starred ?? [], controls) : null),
    [ready, h, inventory, naming, parameters, starred, controls],
  );
  const context = useMemo(() => ({ h, inventory, act: createAct(h) }), [h, inventory]);
  const room = areaId === null ? null : panel?.rooms.find((r) => r.areaId === areaId);
  return (
    <main className={pageMainClass}>
      <PanelContext.Provider value={context}>
        {/* The space below keeps Ask Taxis off the last card's controls. */}
        <div className="mx-auto flex min-w-0 max-w-7xl flex-col gap-3 sm:gap-5 sm:pb-20">
          {!panel ? (
            <p role="status" className="text-muted">
              Loading your rooms…
            </p>
          ) : areaId === null ? (
            <Home panel={panel} />
          ) : room ? (
            <RoomPage key={room.areaId} room={room} />
          ) : (
            <div className="flex flex-col gap-2">
              <h1 className="text-xl font-semibold tracking-tight">No such room</h1>
              <p className="text-muted">There is nothing to control here. The room may have been removed or renamed.</p>
              <BackToControl />
            </div>
          )}
        </div>
        <Question />
        <Message />
      </PanelContext.Provider>
    </main>
  );
}

function Home({ panel }: { panel: Panel }) {
  const { h } = usePanel();
  const [query, setQuery] = useState("");
  const [unplaced, setUnplaced] = useState(false);
  const cards = panel.rooms.length > 0;
  const loose = panel.unplaced.length;
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-xl font-semibold tracking-tight">{h.home.name}</h1>
        <LiveStatus className="order-last w-full text-sm sm:order-none sm:w-auto" />
        <SearchBox panel={panel} query={query} setQuery={setQuery} />
      </div>
      {query.trim() ? (
        <SearchResults panel={panel} query={query} />
      ) : (
        <>
          <House panel={panel} />
          <Favourites panel={panel} stars={cards || loose > 0} />
          <Blocks
            blocks={panel.floors.map((floor) => {
              const rooms = panel.rooms.filter((r) => r.floorId === floor.id);
              return {
                key: floor.id ?? "",
                count: rooms.length,
                node: (
                  <section aria-label={floor.name} className="flex flex-col gap-2">
                    {panel.floors.length > 1 && <h2 className="text-sm font-semibold text-muted">{floor.name}</h2>}
                    <ul className={tileGrid}>
                      {rooms.map((r) => (
                        <RoomCard key={r.areaId} room={r} />
                      ))}
                    </ul>
                  </section>
                ),
              };
            })}
          />
          {loose > 0 &&
            (cards ? (
              <details onToggle={(e) => setUnplaced(e.currentTarget.open)}>
                <summary className="min-h-11 cursor-pointer py-3 font-medium">Not in a room ({loose})</summary>
                {unplaced && <Loose panel={panel} />}
              </details>
            ) : (
              <Loose panel={panel} />
            ))}
        </>
      )}
    </>
  );
}

/** What is in no room, by kind, and how to change that. */
function Loose({ panel }: { panel: Panel }) {
  const { h } = usePanel();
  const cards = panel.rooms.length > 0;
  const { total, suggested, tab } = useMemo(() => {
    const ids = panel.unplaced.map((c) => c.entityId);
    return suggestedThings(h, ids);
  }, [h, panel.unplaced]);
  return (
    <div className="flex flex-col gap-3">
      {(suggested > 0 || !cards) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p>
            {suggested
              ? `${total === 1 ? "1 device isn't" : `${total} devices aren't`} in a room yet. Taxis can suggest a room for ${total === 1 ? "it" : `${suggested} of them`}.`
              : "Your devices aren't in rooms yet. Rooms make this panel."}
          </p>
          <a
            href={tab === "entities" ? "#unassigned/entities" : "#unassigned"}
            className="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-sm font-medium text-accent hover:bg-sunken"
          >
            Put them in rooms
          </a>
        </div>
      )}
      <Blocks blocks={kindBlocks((kind) => panel.unplaced.filter((c) => SECTION[c.domain] === kind), undefined, 60).filter((block) => block.count > 0)} />
    </div>
  );
}

/** Before something opens or unlocks. A native dialog: Escape says no, and focus returns. */
function Question() {
  const pending = useSyncExternalStore(asking.subscribe, asking.get);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (pending && !dialog.current?.open) dialog.current?.showModal();
    if (!pending) dialog.current?.close();
  }, [pending]);
  // Leaving the page is a no.
  useEffect(() => () => asking.get()?.answer(false), []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="panel-question"
      onCancel={(e) => {
        e.preventDefault();
        pending?.answer(false);
      }}
      className="m-auto w-[min(24rem,calc(100vw-2rem))] rounded-xl border border-line bg-surface p-4 text-fg backdrop:bg-black/40"
    >
      <p id="panel-question" className="text-base font-medium">
        {pending?.question}
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <Press autoFocus onClick={() => pending?.answer(false)}>
          Cancel
        </Press>
        <Press className="!border-transparent !bg-accent !text-[var(--on-accent)]" onClick={() => pending?.answer(true)}>
          Yes
        </Press>
      </div>
    </dialog>
  );
}

/** What a press came to, said politely and shown for a while. */
function Message() {
  const current = useSyncExternalStore(message.subscribe, message.get);
  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(() => message.set(null), 6000);
    return () => clearTimeout(timer);
  }, [current]);
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed right-20 bottom-5 left-4 z-30 flex justify-start">
      {current && (
        <p key={current.n} className="max-w-md rounded-lg border border-line bg-surface px-3 py-2 text-sm font-medium">
          {current.text}
        </p>
      )}
    </div>
  );
}
