import { House } from "lucide-react";
import { useState } from "react";
import type { AreaReadiness } from "../../shared/guide.ts";
import type { RecipeInstalled } from "../../shared/recipes.ts";
import type { OwnControls, RoomPossibilities } from "../../shared/room-possibilities.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { deferredView } from "./deferred-view.tsx";
import { GoLiveCard } from "./go-live-card.tsx";
import { HomeDiagnosis } from "./home-diagnosis.tsx";
import { HomeRooms } from "./home-rooms.tsx";
import { OwnCheck } from "./room-possibilities.tsx";
import type { Route } from "./state.tsx";
import { Button } from "./ui.tsx";

type Go = (route: Route) => void;

const count = (n: number, singular: string, plural: string) => `${n.toLocaleString()} ${n === 1 ? singular : plural}`;

const WholeHouseGuideContent = deferredView("the whole-house guide", async () => (await import("./home-whole-house-guide.tsx")).default);

export function HomeDashboard({
  h,
  go,
  areas,
  possibilities,
  controls,
  retryControls,
  installed,
  recipeError,
  notReady,
  counting,
  loadingText,
  retry,
  guideAlert,
}: {
  h: Hierarchy;
  go: Go;
  areas: AreaReadiness[];
  possibilities: ReadonlyMap<string, RoomPossibilities>;
  controls: OwnControls;
  retryControls: () => void;
  installed: RecipeInstalled | null;
  recipeError: string | null;
  notReady: boolean;
  counting: boolean;
  loadingText: string;
  retry: () => void;
  guideAlert?: React.ReactNode;
}) {
  const read = new Date(h.fetchedAt);
  const fullRead = `Home Assistant read ${read.toLocaleString()}`;
  const shortRead =
    read.toDateString() === new Date().toDateString() ? read.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : read.toLocaleString();
  return (
    <>
      <header className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
          <House className="size-5 self-center text-accent" aria-hidden />
          Overview
        </h1>
        <p className="text-[13px] text-muted">
          {count(h.counts.areas, "room", "rooms")} · {count(h.counts.devices, "device", "devices")} ·{" "}
          {count(h.counts.entities, "active entity", "active entities")}
        </p>
        <p className="ml-auto text-xs text-muted" title={fullRead}>
          <time dateTime={h.fetchedAt}>
            <span aria-hidden>Read {shortRead}</span>
            <span className="sr-only">{fullRead}</span>
          </time>
        </p>
      </header>
      {/* One column on a phone, in this order; problems and Go live sit to the right of the rooms on a wide screen. */}
      <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
        <div className="min-w-0 lg:col-start-2 lg:row-start-1">
          <HomeDiagnosis h={h} go={go} />
        </div>
        <div className="min-w-0 lg:col-start-1 lg:row-span-2 lg:row-start-1">
          <HomeRooms h={h} go={go} areas={areas} possibilities={possibilities} counting={counting}>
            {guideAlert}
            {(counting || (notReady && !guideAlert)) && (
              <p role="status" className={counting ? "sr-only" : "text-xs text-muted"}>
                {loadingText}
              </p>
            )}
            {!counting && !notReady && installed === null && <p className="text-xs text-warn">Taxis hasn't checked what is installed yet.</p>}
            {!counting && !notReady && <OwnCheck controls={controls} retry={retryControls} />}
            {recipeError && installed === null && (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-warn">
                Automation status could not be read.
                <Button onClick={retry}>Retry reading automations</Button>
              </div>
            )}
          </HomeRooms>
        </div>
        <div className="min-w-0 self-start lg:col-start-2 lg:row-start-2">
          <GoLiveCard go={go} fetchedAt={h.fetchedAt} />
        </div>
      </div>
      <WholeHouseGuide h={h} go={go} installed={installed} recipeError={recipeError} retry={retry} />
    </>
  );
}

function WholeHouseGuide({
  h,
  go,
  installed,
  recipeError,
  retry,
}: {
  h: Hierarchy;
  go: Go;
  installed: RecipeInstalled | null;
  recipeError: string | null;
  retry: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="w-fit cursor-pointer rounded py-1 text-[13px] text-accent">Whole-house guide</summary>
      {open && <WholeHouseGuideContent h={h} go={go} installed={installed} recipeError={recipeError} retry={retry} />}
    </details>
  );
}
