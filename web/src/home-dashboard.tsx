import { ArrowRight, Cpu, DoorOpen, House, Layers3, ListChecks, RotateCcw } from "lucide-react";
import { useMemo, useState } from "react";
import { GUIDE_STAGES, type AreaReadiness } from "../../shared/guide.ts";
import type { RecipeInstalled } from "../../shared/recipes.ts";
import type { OwnControls, RoomPossibilities } from "../../shared/room-possibilities.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { deferredView } from "./deferred-view.tsx";
import { readRoomAutomationSelection } from "./guide-room-selection.ts";
import { activeHomeRooms, roomWorkReason } from "./home-dashboard-data.ts";
import { GoLiveCard } from "./go-live-card.tsx";
import { HomeDiagnosis } from "./home-diagnosis.tsx";
import { readHomeRoom } from "./home-room-memory.ts";
import { HouseSummary } from "./room-possibilities.tsx";
import { CompactRoomChooser, roomStage } from "./room-chooser.tsx";
import { AREAS_HOME, useTaxis, type Route } from "./state.tsx";
import { Button, PageHeader, Section } from "./ui.tsx";

type Go = (route: Route) => void;

const WholeHouseGuideContent = deferredView("the whole-house guide", async () => (await import("./home-whole-house-guide.tsx")).default);

const roomRoute = (areaId: string): Route => ({ page: "guide", areaId });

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
  loadingText: string;
  retry: () => void;
  guideAlert?: React.ReactNode;
}) {
  const { changes } = useTaxis();
  const [lastRoomId] = useState(readHomeRoom);
  const active = useMemo(() => activeHomeRooms(areas), [areas]);
  const resumeId = (lastRoomId && Object.hasOwn(h.areas, lastRoomId) ? lastRoomId : active[0]?.areaId) ?? null;
  const resumeRoom = resumeId ? h.areas[resumeId] : null;
  const resumeAssessment = areas.find(({ areaId }) => areaId === resumeId);
  const resumedRecord = resumeId ? readRoomAutomationSelection(resumeId)?.record : undefined;
  const resumedAutomation = resumeAssessment?.automations.find((automation) => automation.key === resumedRecord);
  const resumedTool =
    resumedRecord === "equipment" ? "Room equipment" : resumedRecord === "legacy-test" && resumeAssessment?.testRecord ? "Previous room observations" : null;
  const resumeStatus = resumedTool ?? resumedAutomation?.label ?? (resumeAssessment ? roomStage(resumeAssessment) : null);
  const workReason = resumedTool
    ? null
    : resumedAutomation
      ? resumedAutomation.stage === "choose"
        ? "Review required equipment."
        : GUIDE_STAGES[resumedAutomation.stage]
      : resumeAssessment
        ? roomWorkReason(resumeAssessment)
        : null;

  return (
    <>
      <PageHeader title="Overview" icon={<House className="size-5 text-accent" aria-hidden />} description={h.home.name} />
      <GoLiveCard go={go} fetchedAt={h.fetchedAt} />
      <HomeDiagnosis h={h} go={go} />
      {guideAlert}
      <div className="grid min-w-0 gap-3 md:grid-cols-2">
        <section
          aria-labelledby="home-organize-room"
          className="min-w-0 rounded-xl border border-accent/30 bg-linear-to-br from-accent-soft to-surface p-4 sm:p-5"
        >
          <div className="mb-3 flex items-start gap-3">
            <span className="rounded-lg border border-accent/20 bg-surface p-2 text-accent">
              <DoorOpen className="size-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <h2 id="home-organize-room" className="text-lg font-semibold tracking-tight">
                Organize a room
              </h2>
              <p className="mt-0.5 text-[13px] text-muted">Review its equipment and choose what you want it to do.</p>
            </div>
          </div>
          <CompactRoomChooser h={h} go={go} areas={areas} />
        </section>

        <section aria-labelledby="home-resume-room" className="flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <span className="rounded-lg border border-line bg-bg p-2 text-accent">
              <RotateCcw className="size-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <h2 id="home-resume-room" className="text-lg font-semibold tracking-tight">
                Resume work
              </h2>
              {resumeRoom ? (
                <>
                  <p className="mt-0.5 break-words text-[13px] font-medium">
                    {resumeRoom.name}
                    {resumeAssessment && <span className="font-normal text-muted"> · {resumeAssessment.floor}</span>}
                  </p>
                  {resumeStatus && <p className="mt-1 text-[13px] text-accent">{resumeStatus}</p>}
                  {workReason && <p className="mt-0.5 text-xs text-muted">{workReason}</p>}
                </>
              ) : (
                <p className="mt-0.5 text-[13px] text-muted">
                  {changes.length ? "Continue with the changes already waiting for review." : "The last room you open will appear here."}
                </p>
              )}
            </div>
          </div>
          {resumeRoom && (
            <Button className="min-h-10 self-start text-left" onClick={() => go(roomRoute(resumeRoom.id))}>
              <span className="wrap-anywhere">Resume {resumeRoom.name}</span> <ArrowRight className="size-4 shrink-0" aria-hidden />
            </Button>
          )}
          {changes.length > 0 && (
            <button
              type="button"
              onClick={() => go({ page: "changes" })}
              className="flex min-h-10 items-center gap-2 self-start text-left text-[13px] font-medium text-warn hover:underline"
            >
              <ListChecks className="size-4 shrink-0" aria-hidden />
              Review {changes.length} pending {changes.length === 1 ? "change" : "changes"}
            </button>
          )}
        </section>
      </div>

      <Section id="home-rooms" title="What your rooms can do">
        {notReady ? (
          <p role="status" className="rounded-lg border border-line bg-surface p-3 text-[13px] text-muted">
            {loadingText}
          </p>
        ) : (
          <HouseSummary areas={areas} possibilities={possibilities} installed={installed !== null} controls={controls} retry={retryControls} go={go} />
        )}
        {recipeError && installed === null && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-warn">
            Automation status could not be read.
            <Button onClick={retry}>Retry reading automations</Button>
          </div>
        )}
      </Section>

      <Section
        id="home-inventory"
        title="House inventory"
        actions={
          <Button tone="ghost" onClick={() => go(AREAS_HOME)}>
            Browse inventory <ArrowRight className="size-4" aria-hidden />
          </Button>
        }
      >
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-4">
          {[
            { label: "Floors", value: h.counts.floors, icon: Layers3 },
            { label: "Rooms", value: h.counts.areas, icon: DoorOpen },
            { label: "Devices", value: h.counts.devices, icon: Cpu },
            { label: "Active entities", value: h.counts.entities, icon: ListChecks },
          ].map(({ label, value, icon: Icon }) => (
            <div key={label} className="flex min-w-0 items-center gap-2 bg-surface px-3 py-2.5">
              <Icon className="size-4 shrink-0 text-muted" aria-hidden />
              <div className="min-w-0">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="text-base leading-tight font-semibold tabular-nums">{value.toLocaleString()}</dd>
              </div>
            </div>
          ))}
        </dl>
      </Section>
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
    <details className="rounded-lg border border-line bg-surface" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer rounded-lg px-3 py-2.5 text-[13px] font-medium hover:bg-sunken">Whole-house guide</summary>
      {open && <WholeHouseGuideContent h={h} go={go} installed={installed} recipeError={recipeError} retry={retry} />}
    </details>
  );
}
