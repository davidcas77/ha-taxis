import { Search as SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { Panel } from "../../../shared/panel.ts";
import { usePanel } from "./hooks.ts";
import { searchPanel } from "./model.ts";
import { tileGrid } from "./parts.tsx";
import { ControlRow } from "./row.tsx";

/** The field: behind a button on a phone, open from the sm breakpoint. "/" goes to it. */
export function SearchBox({ panel, query, setQuery }: { panel: Panel; query: string; setQuery: (q: string) => void }) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const wanted = useRef(false);
  const show = () => {
    wanted.current = true;
    setOpen(true);
    input.current?.focus();
  };
  useEffect(() => {
    if (wanted.current) input.current?.focus();
    wanted.current = false;
  }, [open]);
  useEffect(() => {
    const slash = (event: KeyboardEvent) => {
      const at = event.target as HTMLElement;
      if (event.key !== "/" || event.ctrlKey || event.metaKey || at.closest("input, textarea, select, dialog, [contenteditable]")) return;
      event.preventDefault();
      show();
    };
    window.addEventListener("keydown", slash);
    return () => window.removeEventListener("keydown", slash);
  }, []);
  return (
    <>
      <button
        type="button"
        aria-label="Search"
        aria-expanded={open}
        onClick={() => (open ? (setOpen(false), setQuery("")) : show())}
        className="ml-auto flex size-11 items-center justify-center rounded-lg text-muted hover:bg-sunken sm:hidden"
      >
        <SearchIcon className="size-5" aria-hidden />
      </button>
      <input
        ref={input}
        type="search"
        aria-label="Find a room or device"
        placeholder="Find a room or device"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            if (!query) setOpen(false);
            setQuery("");
          }
          const [first] = searchPanel(panel, query, (id) => id).rooms;
          if (e.key === "Enter" && first) window.location.hash = `#control/${encodeURIComponent(first.areaId)}`;
        }}
        className={`h-11 w-full rounded-lg border border-line bg-surface px-3 text-sm sm:ml-auto sm:block sm:w-72 ${open ? "" : "hidden"}`}
      />
    </>
  );
}

export function SearchResults({ panel, query }: { panel: Panel; query: string }) {
  const { h } = usePanel();
  const { rooms, controls } = searchPanel(panel, query, (id) => h.entities[id]?.name ?? id);
  return (
    <section aria-label="Search results" className="flex flex-col gap-3">
      <p role="status" className="sr-only">
        {rooms.length + controls.length} found
      </p>
      {!rooms.length && !controls.length && <p className="text-muted">Nothing is called that.</p>}
      {rooms.length > 0 && (
        <ul className={tileGrid}>
          {rooms.map((room) => (
            <li key={room.areaId}>
              <a
                href={`#control/${encodeURIComponent(room.areaId)}`}
                className="flex min-h-11 items-center rounded-xl border border-line bg-surface px-3 font-semibold hover:bg-sunken"
              >
                {room.name}
              </a>
            </li>
          ))}
        </ul>
      )}
      <ul className={tileGrid}>
        {controls.map(({ control, room }) => (
          <ControlRow key={control.entityId} control={control} room={room?.name} roomShown />
        ))}
      </ul>
    </section>
  );
}
