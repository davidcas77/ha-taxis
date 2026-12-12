import { Search } from "lucide-react";
import type { ReactNode } from "react";
import type { Hierarchy } from "../../shared/types.ts";
import type { AreaTab, Route, Selection } from "./route.ts";
import { SearchResults, SpaceTree, SpaceView, type Filters } from "./spaces.tsx";
import { pageMainClass } from "./ui.tsx";

export function AreasPage({
  h,
  sel,
  tab,
  go,
  select,
  query,
  setQuery,
  filters,
  setMaintenance,
  setDisabled,
  showEmpty,
  setShowEmpty,
}: {
  h: Hierarchy;
  sel: Selection;
  tab: AreaTab;
  go: (route: Route) => void;
  select: (selection: Selection) => void;
  query: string;
  setQuery: (value: string) => void;
  filters: Filters;
  setMaintenance: (value: boolean) => void;
  setDisabled: (value: boolean) => void;
  showEmpty: boolean;
  setShowEmpty: (value: boolean) => void;
}) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
      <aside className="flex max-h-[45vh] shrink-0 flex-col border-b border-line bg-surface md:max-h-none md:w-72 md:border-r md:border-b-0">
        <div className="border-b border-line p-2.5">
          <label className="flex items-center gap-2 rounded-md border border-line bg-bg px-2 py-1.5">
            <Search className="size-4 text-muted" aria-hidden />
            <input
              id="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find an area or entity"
              aria-label="Find an area or entity"
              className="w-full bg-transparent text-[13px] outline-none placeholder:text-muted"
            />
          </label>
        </div>
        <SpaceTree h={h} sel={sel} select={select} filters={filters} query={query} showEmpty={showEmpty} />
        <div className="flex flex-col gap-1 border-t border-line p-2.5 text-[12px] text-muted">
          <Toggle id="show-maintenance" checked={filters.maintenance} onChange={setMaintenance}>
            Show config and diagnostic entities
          </Toggle>
          <Toggle id="show-disabled" checked={filters.disabled} onChange={setDisabled}>
            Show disabled and hidden entities
          </Toggle>
          <Toggle id="show-empty" checked={showEmpty} onChange={setShowEmpty}>
            Show empty areas
          </Toggle>
        </div>
      </aside>
      <main className={pageMainClass}>
        {query.trim() ? (
          <SearchResults h={h} query={query} filters={filters} select={select} />
        ) : (
          <SpaceView h={h} sel={sel} tab={tab} go={go} select={select} filters={filters} />
        )}
      </main>
    </div>
  );
}

function Toggle({ id, checked, onChange, children }: { id: string; checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-center gap-2">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="accent-[var(--accent)]" />
      {children}
    </label>
  );
}
