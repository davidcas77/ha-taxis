import {
  Blinds,
  ChevronRight,
  DoorOpen,
  Droplets,
  Fan,
  Gauge,
  Lightbulb,
  Music,
  Thermometer,
  Trees,
  UserRound,
  WashingMachine,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AreaGuideChoice, AreaReadiness } from "../../shared/guide.ts";
import { recipeWanted, setRecipeWanted } from "../../shared/inventory.ts";
import {
  automationsControlling,
  OWN_UNKNOWN,
  planSetup,
  type OwnControls,
  type PossibilityKey,
  type PossibilityRow,
  type RoomContext,
  type RoomPossibilities,
  type RowIcon,
  type RowTarget,
} from "../../shared/room-possibilities.ts";
import { ExistingLightControllers } from "./guide-room-lighting.tsx";
import type { RoomRecord, RoomStep } from "./guide-room-selection.ts";
import { RECIPES, useTaxis, type Route } from "./state.tsx";
import { Button } from "./ui.tsx";

const ICONS: Record<RowIcon, LucideIcon> = {
  light: Lightbulb,
  presence: UserRound,
  climate: Thermometer,
  media: Music,
  fan: Fan,
  outdoor: Trees,
  opening: DoorOpen,
  appliance: WashingMachine,
  leak: Droplets,
  cover: Blinds,
  sensor: Gauge,
};

const GROUPS = [
  { key: "have", title: "You have it already" },
  { key: "now", title: "You can have it now" },
  { key: "check", title: "Check these first" },
  { key: "more", title: "If you want more" },
] as const;

type Go = (route: Route) => void;
type Open = (record: RoomRecord, step?: RoomStep) => void;

export function PossibilityGroups({
  context,
  area,
  result,
  controls,
  retry,
  go,
  open,
  saveChoice,
}: {
  context: RoomContext;
  area: AreaReadiness;
  result: RoomPossibilities;
  controls: OwnControls;
  retry: () => void;
  go: Go;
  open: Open;
  saveChoice: (choice: AreaGuideChoice) => Promise<string | null>;
}) {
  const [setup, setSetup] = useState<PossibilityKey | null>(null);
  const [allChecks, setAllChecks] = useState(false);
  const follow = (target: RowTarget) => {
    switch (target.type) {
      case "setup":
        return setSetup(target.key);
      case "detail":
        return open(target.key, target.step);
      case "equipment":
        return open("equipment");
      case "recipes":
        return go(RECIPES);
      case "changes":
        return go({ page: "changes" });
      case "automation":
        return go({ page: "organize", type: "automations", id: target.entityId });
    }
  };
  const nothing = GROUPS.every(({ key }) => !result[key].length);
  return (
    <section aria-label="What this room can do" className="grid min-w-0 gap-4">
      <OwnCheck controls={controls} retry={retry} />
      {nothing && <p className="rounded-lg border border-line bg-surface p-3 text-[13px] text-muted">Nothing to set up here yet.</p>}
      {GROUPS.map(({ key, title }) => {
        const rows = result[key];
        if (!rows.length) return null;
        return (
          <section key={key} aria-labelledby={`room-${key}`} className="grid min-w-0 gap-2">
            <h2 id={`room-${key}`} className="text-sm font-semibold">
              {title} <span className="font-normal text-muted">{rows.length}</span>
            </h2>
            <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
              {(key === "check" && !allChecks ? rows.slice(0, 5) : rows).map((row) => (
                <li key={row.id} className="min-w-0 p-3">
                  <Row row={row} expanded={setup === row.id} onAction={follow} />
                  {setup === row.id && [row.action, row.second].some((action) => action?.target.type === "setup") && (
                    <SetupPanel
                      context={context}
                      area={area}
                      possibility={setup}
                      title={row.title}
                      controls={controls}
                      go={go}
                      open={open}
                      saveChoice={saveChoice}
                      close={() => setSetup(null)}
                    />
                  )}
                </li>
              ))}
            </ul>
            {key === "check" && !allChecks && rows.length > 5 && (
              <Button tone="ghost" className="min-h-9 justify-self-start" onClick={() => setAllChecks(true)}>
                Show {rows.length - 5} more
              </Button>
            )}
          </section>
        );
      })}
      {result.off.length > 0 && <p className="text-xs text-muted">Turned off for this room: {result.off.join(", ")}.</p>}
    </section>
  );
}

function OwnCheck({ controls, retry }: { controls: OwnControls; retry: () => void }) {
  if (typeof controls !== "string") return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 text-xs text-warn">
      <p>{OWN_UNKNOWN[controls]}</p>
      {controls === "failed" && <Button onClick={retry}>Try again</Button>}
    </div>
  );
}

function Row({ row, expanded, onAction }: { row: PossibilityRow; expanded: boolean; onAction: (target: RowTarget) => void }) {
  const Icon = ICONS[row.icon];
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      <Icon className="size-5 shrink-0 self-start text-accent" aria-hidden />
      <div className="min-w-0 flex-1 basis-48">
        <h3 className="wrap-anywhere text-[13px] font-semibold">{row.title}</h3>
        <p className="wrap-anywhere text-xs text-muted">{row.detail}</p>
        {row.note && <p className="text-xs text-warn">{row.note}</p>}
      </div>
      <div className="ml-8 flex flex-wrap gap-2 sm:ml-auto">
        {row.second && (
          <Button
            tone="ghost"
            className="min-h-9"
            aria-label={`${row.second.label}: ${row.title}`}
            aria-expanded={row.second.target.type === "setup" ? expanded : undefined}
            onClick={() => onAction(row.second!.target)}
          >
            {row.second.label}
          </Button>
        )}
        <Button
          tone={row.action.target.type === "setup" ? "primary" : "plain"}
          className="min-h-9"
          aria-label={`${row.action.label}: ${row.title}`}
          aria-expanded={row.action.target.type === "setup" ? expanded : undefined}
          onClick={() => onAction(row.action.target)}
        >
          {row.action.label}
        </Button>
      </div>
    </div>
  );
}

function SetupPanel({
  context,
  area,
  possibility,
  title,
  controls,
  go,
  open,
  saveChoice,
  close,
}: {
  context: RoomContext;
  area: AreaReadiness;
  possibility: PossibilityKey;
  title: string;
  controls: OwnControls;
  go: Go;
  open: Open;
  saveChoice: (choice: AreaGuideChoice) => Promise<string | null>;
  close: () => void;
}) {
  const { propose, saveInventory, reviewChanges, busy, inventorySaving, parametersSaving } = useTaxis();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkingLights, setCheckingLights] = useState(possibility === "motion_lights");
  const panel = useRef<HTMLDivElement>(null);
  const { h, installed, inventory } = context;
  const plan = useMemo(() => (installed ? planSetup({ ...context, installed }, area, possibility) : null), [context, installed, area, possibility]);
  const ready = plan?.ok && plan.inputs.length > 0 ? plan : null;
  const record = area.automations.find(({ key }) => key === possibility);
  const acting = automationsControlling(context, area.areaId, possibility, controls);
  useEffect(() => panel.current?.focus(), []);
  // Without a list of changes there is nothing to confirm here: the step by
  // step setup shows what is in the way.
  useEffect(() => {
    if (ready || saving) return;
    close();
    if (record) open(record.key, "equipment");
    else go(RECIPES);
  }, [ready, saving]);
  if (!ready) return null;

  const add = async () => {
    setSaving(true);
    setError(null);
    try {
      let saved = false;
      const off = ready.recipes.filter((recipe) => !recipeWanted(inventory, area.areaId, recipe, h));
      if (off.length) {
        const problem = await saveInventory((settings) => off.reduce((next, recipe) => setRecipeWanted(next, area.areaId, recipe, true, h), settings));
        if (problem) return setError(`Nothing was added. ${problem}`);
        saved = true;
      }
      if (record && !record.selected && record.goals.length) {
        const choice = area.choice ?? { profile: "other" as const, goals: [] };
        const problem = await saveChoice({ ...choice, goals: [...choice.goals, record.goals[0]] });
        if (problem) return setError(`${saved ? "The room’s choice was saved, but nothing was added." : "Nothing was added."} ${problem}`);
        saved = true;
      }
      if (await propose(ready.inputs)) close();
      else setError(`${saved ? "Your choice for this room was saved, but nothing was added." : "Nothing was added."} The message below says why.`);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div ref={panel} tabIndex={-1} role="group" aria-label={`Set up ${title}`} className="mt-3 grid min-w-0 gap-2 border-t border-line pt-3 text-xs">
      <p className="font-semibold">This will make:</p>
      <ul className="ml-4 list-disc">
        {ready.makes.map((item) => (
          <li key={item} className="wrap-anywhere">
            {item}
          </li>
        ))}
      </ul>
      {acting === null ? null : typeof controls === "string" ? (
        <p className="text-warn">{OWN_UNKNOWN[controls]}</p>
      ) : acting.length > 0 ? (
        <div>
          <p className="font-semibold">Your automations that also control the same devices:</p>
          <ul className="ml-4 list-disc">
            {acting.map((item) => (
              <li key={item.entityId} className="wrap-anywhere">
                {item.name}
                {!item.on && " (off)"}
              </li>
            ))}
          </ul>
          {acting.some((item) => item.on) && <p className="text-warn">Both would act.</p>}
        </div>
      ) : (
        <p className="text-muted">None of your automations control these devices.</p>
      )}
      {possibility === "motion_lights" && <ExistingLightControllers h={h} area={area} go={go} onChecking={setCheckingLights} />}
      <p className="text-muted">
        {reviewChanges
          ? "Nothing changes in your home until you apply it in Changes. The automation is then switched on."
          : "You see the changes before they are applied. The automation is then switched on."}
      </p>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button tone="primary" disabled={saving || busy || inventorySaving || parametersSaving || checkingLights} onClick={() => void add()}>
          {reviewChanges ? "Add to changes" : "Preview and apply"}
        </Button>
        <Button tone="ghost" disabled={saving} onClick={close}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function HouseSummary({
  areas,
  possibilities,
  installed,
  controls,
  retry,
  go,
}: {
  areas: readonly AreaReadiness[];
  possibilities: ReadonlyMap<string, RoomPossibilities>;
  installed: boolean;
  controls: OwnControls;
  retry: () => void;
  go: Go;
}) {
  const rooms = areas.flatMap((area) => {
    const result = possibilities.get(area.areaId);
    return result ? [{ area, have: result.have.length, now: result.now.length, check: result.check.length }] : [];
  });
  rooms.sort((a, b) => Number(b.now + b.check > 0) - Number(a.now + a.check > 0));
  const total = (key: "have" | "now" | "check") => rooms.reduce((sum, room) => sum + room[key], 0);
  const counts = (have: number, now: number, check: number) =>
    [have && `${have} already there`, now && `${now} you can have now`, check && `${check} to check`].filter(Boolean).join(" · ") || "Nothing to set up yet";
  if (!rooms.length) return <p className="rounded-lg border border-line bg-surface p-3 text-[13px] text-muted">Your rooms appear here.</p>;
  return (
    <div className="grid gap-2">
      <p className="text-[13px]">In the whole house: {counts(total("have"), total("now"), total("check"))}.</p>
      {!installed && <p className="text-xs text-warn">Taxis hasn't checked what is installed yet.</p>}
      <OwnCheck controls={controls} retry={retry} />
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
        {rooms.map(({ area, have, now, check }) => (
          <li key={area.areaId}>
            <button
              type="button"
              onClick={() => go({ page: "guide", areaId: area.areaId })}
              className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-1.5 text-left hover:bg-accent-soft"
            >
              <span className="min-w-0 flex-1">
                <span className="block wrap-anywhere text-[13px] font-semibold">
                  {area.name} <span className="font-normal text-muted">· {area.floor}</span>
                </span>
                <span className="block text-xs text-muted">{counts(have, now, check)}</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
