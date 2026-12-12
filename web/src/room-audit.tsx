import { ArrowRight, LampDesk, Layers3, Radio } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { AreaReadiness, AutomationEquipmentCheck, RoomAutomation } from "../../shared/guide.ts";
import { equipmentIsReporting } from "../../shared/guide-automations.ts";
import type { RoomLightControllersResponse } from "../../shared/health/lights.ts";
import { CAPABILITY_LABEL, type InventoryRow } from "../../shared/inventory.ts";
import type { RecipeInstalled } from "../../shared/recipes.ts";
import type { AreaNode, EntityItem, Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import type { RoomRecord } from "./guide-room-selection.ts";
import { IntegrationIncidentCard } from "./integration-incident.tsx";
import { roomAudit, roomReading, type SharedMotionInputs } from "./room-audit-data.ts";
import { hasEnabledMotionLighting, RoomLightBehavior } from "./room-light-behavior.tsx";
import { RoomMotionLightReview } from "./room-motion-light-review.tsx";
import { RoomOccupancyReview } from "./room-occupancy-review.tsx";
import { useTaxis, type Route } from "./state.tsx";
import { Button, Section } from "./ui.tsx";

type Go = (route: Route) => void;
const equipmentState: Record<AutomationEquipmentCheck["status"], string> = {
  ready: "Reporting",
  missing: "Missing",
  unavailable: "Unavailable",
  review: "Needs selection",
  queued: "Assignment queued",
};

function Reading({ entity, row }: { entity: EntityItem; row?: InventoryRow }) {
  const reported = entity.lastReported ?? entity.lastChanged;
  return (
    <span className="text-xs text-muted">
      {roomReading(entity, row?.capability)}
      {reported && (
        <>
          {" · "}
          <time dateTime={reported} title={new Date(reported).toLocaleString()}>
            {new Date(reported).toLocaleDateString(undefined, { month: "short", day: "numeric" })}{" "}
            {new Date(reported).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
          </time>
        </>
      )}
    </span>
  );
}

function MotionInputMatches({ matches, go }: { matches: readonly SharedMotionInputs[]; go: Go }) {
  if (!matches.length) return null;
  const groups = matches.reduce((count, match) => count + match.groups.length, 0);
  return (
    <details className="min-w-0 rounded-lg border border-line bg-surface p-3">
      <summary className="cursor-pointer rounded text-sm font-semibold">
        Same motion inputs <span className="font-normal text-muted">· {groups} groups</span>
      </summary>
      <div className="mt-2 grid gap-2 text-xs">
        <p>
          These groups share their direct sensors, so they cannot confirm different zones independently. Compare each helper’s settings and the automations that
          use it.
        </p>
        {matches.map(({ groups, inputs }) => (
          <div key={groups[0].entityId} className="grid gap-2 rounded-md border border-line p-2.5 sm:grid-cols-2">
            <div className="min-w-0">
              <p className="font-medium">Motion groups</p>
              <ul className="mt-1 grid gap-1">
                {groups.map((group) => (
                  <li key={group.entityId} className="min-w-0">
                    <button
                      type="button"
                      className="block min-h-8 max-w-full rounded text-left font-medium text-accent wrap-anywhere hover:underline"
                      aria-label={`Inspect ${group.name} (${group.entityId})`}
                      onClick={() => go({ page: "organize", type: "helpers", id: group.entityId })}
                    >
                      {group.name}
                    </button>
                    <code className="block text-muted wrap-anywhere">{group.entityId}</code>
                  </li>
                ))}
              </ul>
            </div>
            <div className="min-w-0">
              <p className="font-medium">Shared sensors</p>
              <ul className="mt-1 grid gap-1">
                {inputs.map((input) => (
                  <li key={input.entityId} className="grid wrap-anywhere">
                    <span>{input.name}</span>
                    <code className="text-muted">{input.entityId}</code>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

function InventoryRows({ h, rows }: { h: Hierarchy; rows: readonly InventoryRow[] }) {
  return (
    <ul className="grid gap-2">
      {rows.map((row) => (
        <li key={row.entityId} className="grid min-w-0 gap-0.5 border-l border-line pl-2">
          <span className="wrap-anywhere text-xs font-medium">{row.name}</span>
          <span className="wrap-anywhere text-xs text-muted">
            {row.capability === "door" || row.capability === "window" ? `Reported as ${row.capability} contact` : CAPABILITY_LABEL[row.capability]}
            {row.role && ` · ${row.role === "starts" ? "Starts occupancy" : "Holds occupancy"}`}
            {row.bed && " · Bed sensor"}
            {row.flags.includes("camera") && " · Camera-derived signal"}
            {row.light && ` · ${row.light} light`}
            {!row.counts && " · Excluded from the Taxis equipment plan"}
          </span>
          {h.entities[row.entityId] && <Reading entity={h.entities[row.entityId]} row={row} />}
          <code className="wrap-anywhere text-[11px] text-muted">{row.entityId}</code>
        </li>
      ))}
    </ul>
  );
}

function AuditCard({ title, icon, summary, children }: { title: string; icon: ReactNode; summary: string; children?: ReactNode }) {
  return (
    <section className="min-w-0 rounded-lg border border-line bg-surface p-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        {icon} {title}
      </h3>
      <p className="mt-1 text-xs text-muted">{summary}</p>
      {children && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer rounded text-accent">View {title.toLowerCase()}</summary>
          <div className="mt-2">{children}</div>
        </details>
      )}
    </section>
  );
}

function GoalCheck({ h, check }: { h: Hierarchy; check: AutomationEquipmentCheck }) {
  const ids = [...new Set(check.status === "ready" ? check.usableEntityIds : check.entityIds)];
  return (
    <li className="grid gap-1">
      <span className="text-xs font-medium">
        {check.label}
        <span className={check.status === "ready" ? "ml-1 text-on" : "ml-1 text-warn"}>· {equipmentState[check.status]}</span>
      </span>
      {check.status !== "ready" && <span className="text-xs text-muted">{check.advice}</span>}
      {ids.length > 0 && (
        <ul className="grid gap-0.5 border-l border-line pl-2">
          {ids.map((id) => {
            const entity = h.entities[id];
            return (
              <li key={id} className="wrap-anywhere text-xs text-muted" title={id}>
                {entity?.name ?? id}
                {check.queuedEntityIds.includes(id)
                  ? " · Queued"
                  : entity && (
                      <>
                        {" "}
                        · <Reading entity={entity} />
                      </>
                    )}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

function GoalChecks({
  h,
  goal,
  disabled,
  open,
  go,
  covered,
  night,
}: {
  h: Hierarchy;
  goal: RoomAutomation;
  disabled: boolean;
  open: (record: RoomRecord) => void;
  go: Go;
  covered: boolean;
  night: string | null;
}) {
  const requiredHelpers = goal.helpers.filter(({ required }) => required);
  const helperProblems = requiredHelpers.filter(({ row, pending, available }) => pending || !available || row.status !== "in-place" || row.actionable);
  const firstGap = goal.required.find(({ status }) => status !== "ready");
  const existing = goal.runtime === "enabled" || covered;
  const state = disabled
    ? "Excluded from Taxis plan"
    : existing
      ? "Review current behavior"
      : firstGap
        ? `${equipmentState[firstGap.status]} · ${firstGap.label}`
        : helperProblems.length > 0
          ? "Check required helpers"
          : night
            ? "Check night light target"
            : `${goal.readyRequired} of ${goal.totalRequired} required inputs reporting`;
  return (
    <details className="min-w-0 rounded-lg border border-line bg-surface p-3 text-sm">
      <summary className="cursor-pointer rounded wrap-anywhere">
        <span className="font-medium">{goal.label}</span>
        <span className="ml-2 text-xs text-muted">{state}</span>
      </summary>
      <div className="mt-3 grid gap-3">
        {goal.runtime === "enabled" && <p className="text-xs">Taxis automation enabled in Home Assistant.</p>}
        {goal.runtime === "disabled" && <p className="text-xs text-warn">Taxis automation disabled in Home Assistant.</p>}
        {goal.runtime === "unavailable" && <p className="text-xs text-warn">Taxis automation unavailable in Home Assistant.</p>}
        {disabled ? (
          <p className="text-xs text-muted">This outcome is excluded in the room’s recipe preferences.</p>
        ) : (
          <>
            <p className="text-xs text-muted">
              {goal.readyRequired} of {goal.totalRequired} required inputs reporting for the Taxis setup
              {existing && ". Compare existing rules before using this setup."}
            </p>
            <ul aria-label="Required equipment" className="grid gap-2">
              {goal.required.map((check) => (
                <GoalCheck key={check.key} h={h} check={check} />
              ))}
            </ul>
            {goal.optional.length > 0 && (
              <details className="text-xs">
                <summary className="cursor-pointer font-medium text-accent">Optional equipment ({goal.optional.length})</summary>
                <ul className="mt-2 grid gap-2">
                  {goal.optional.map((check) => (
                    <GoalCheck key={check.key} h={h} check={check} />
                  ))}
                </ul>
              </details>
            )}
            {night && <p className="text-xs text-warn">{night}</p>}
            {requiredHelpers.length > 0 && (
              <div>
                <p className="text-xs font-semibold">Helpers required by the Taxis recipe</p>
                <ul className="mt-1 grid gap-1 text-xs text-muted">
                  {requiredHelpers.map(({ row, pending, available }) => (
                    <li key={row.canonicalId} className="wrap-anywhere">
                      {row.name} ·{" "}
                      {pending
                        ? "Change queued"
                        : row.status === "in-place"
                          ? available
                            ? "In place"
                            : "Unavailable"
                          : {
                              "update-members": "Review membership",
                              adopt: "Compare existing helper",
                              create: "Missing for this recipe",
                              conflict: "Resolve conflict",
                            }[row.status]}
                      {row.membersUnknown || row.membersUnreadable ? " · Membership could not be verified" : ""}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => open(goal.key)}>
            Open {goal.label.toLowerCase()} <ArrowRight className="size-4" aria-hidden />
          </Button>
          {!disabled && helperProblems.length > 0 && (
            <Button tone="ghost" onClick={() => go({ page: "parameters", tab: "helpers" })}>
              Open helper planner
            </Button>
          )}
        </div>
      </div>
    </details>
  );
}

export function RoomAudit({
  h,
  room,
  assessment,
  installed,
  go,
  open,
}: {
  h: Hierarchy;
  room: AreaNode;
  assessment: AreaReadiness | null;
  installed: RecipeInstalled | null;
  go: Go;
  open?: (record: RoomRecord) => void;
}) {
  const { inventory, naming, parameters, changes, version, inventoryLoaded, namingLoaded } = useTaxis();
  const data = useMemo(
    () => roomAudit(h, room, inventory, naming, parameters, assessment, installed, changes),
    [h, room, inventory, naming, parameters, assessment, installed, changes],
  );
  const [coverage, setCoverage] = useState<{ roomId: string; fetchedAt: string; result: RoomLightControllersResponse } | null>(null);
  const controllers = coverage?.roomId === room.id && coverage.fetchedAt === h.fetchedAt ? coverage.result : null;
  const lighting = assessment?.automations.find(({ key }) => key === "motion_lights");
  const inspectLights =
    Boolean(assessment) && namingLoaded && inventoryLoaded && !data.roomChange && (data.lights.some(({ counts }) => counts) || Boolean(lighting?.installed));
  useEffect(() => {
    let active = true;
    setCoverage(null);
    if (inspectLights) {
      void api.roomLightControllers(room.id).then((result) => {
        if (active) setCoverage({ roomId: room.id, fetchedAt: h.fetchedAt, result });
      });
    }
    return () => {
      active = false;
    };
  }, [h.fetchedAt, inspectLights, inventory, naming, room.id]);
  const reporting = (row: InventoryRow) => equipmentIsReporting(h.entities[row.entityId], row.capability);
  const sensorCount = data.sensors.filter(reporting).length;
  const reportingLights = data.lights.filter(reporting).length;
  const whereEquipment = { page: "areas", sel: { kind: "area", id: room.id }, tab: "devices-entities" } as const;
  return (
    <Section
      id="room-audit"
      title="Room overview"
      description={`${data.devices} registered ${data.devices === 1 ? "device" : "devices"} · ${data.active} active ${data.active === 1 ? "entity" : "entities"}`}
      actions={
        <Button tone="ghost" onClick={() => (open ? open("equipment") : go(whereEquipment))}>
          Inspect room equipment <ArrowRight className="size-4" aria-hidden />
        </Button>
      }
    >
      {data.roomChange && (
        <p className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
          Room assignments or settings include queued changes. Recheck the room after reviewing them in Changes.
        </p>
      )}
      {data.empty && data.helpers.length === 0 && data.goals.length === 0 ? (
        <p className="rounded-lg border border-line bg-surface p-3 text-sm">
          No devices or entities are assigned to this area. If the area should control something, check where its devices are assigned in Home Assistant.
        </p>
      ) : (
        <>
          {data.integrations.length > 0 && (
            <section aria-label="Integration issues in this room" className="grid gap-2">
              {data.integrations.map((incident) => (
                <IntegrationIncidentCard key={incident.entry.id} incident={incident} h={h} room={room} go={go} />
              ))}
            </section>
          )}
          {inspectLights && (
            <section aria-label="Existing lighting behavior" className="rounded-lg border border-line bg-surface p-3 text-xs">
              <RoomLightBehavior h={h} result={controllers} go={go} />
            </section>
          )}
          <RoomMotionLightReview key={`motion-light:${room.id}`} h={h} areaId={room.id} />
          <MotionInputMatches key={`motion-inputs:${room.id}`} matches={data.motionInputMatches} go={go} />
          <RoomOccupancyReview key={room.id} h={h} room={room} go={go} ruleInputs={data.occupancyInputs} changesVersion={version} />
          <details className="rounded-lg border border-line bg-surface px-3 py-2 text-xs">
            <summary className="cursor-pointer rounded font-medium wrap-anywhere">
              Sensors {sensorCount}/{data.sensors.length} reporting · Helpers {data.helpers.length} linked · Lights {reportingLights}/{data.lights.length}{" "}
              reporting
            </summary>
            <div className="mt-2 grid gap-2">
              <div className="grid gap-3 sm:grid-cols-3">
                <AuditCard
                  title="Sensors"
                  icon={<Radio className="size-4 shrink-0 text-accent" aria-hidden />}
                  summary={data.sensors.length ? `${sensorCount} of ${data.sensors.length} reporting` : "No supported sensors found in this room."}
                >
                  {data.sensors.length > 0 && <InventoryRows h={h} rows={data.sensors} />}
                </AuditCard>
                <AuditCard
                  title="Groups and helpers"
                  icon={<Layers3 className="size-4 shrink-0 text-accent" aria-hidden />}
                  summary={data.helpers.length ? `${data.helpers.length} linked to this room` : "No room-linked helpers found."}
                >
                  {data.helpers.length > 0 && (
                    <>
                      <ul className="grid gap-2">
                        {data.helpers.map(({ entity, relation }) => (
                          <li key={entity.entityId} className="grid gap-0.5 border-l border-line pl-2">
                            <button
                              type="button"
                              className="wrap-anywhere text-left font-medium text-accent hover:underline"
                              onClick={() => go({ page: "organize", type: "helpers", id: entity.entityId })}
                            >
                              {entity.name}
                            </button>
                            <code className="wrap-anywhere text-muted">{entity.entityId}</code>
                            <span className="text-muted">
                              {relation} · <Reading entity={entity} />
                            </span>
                            {entity.members.length > 0 ? (
                              <span className="wrap-anywhere text-muted">
                                Members · {entity.members.map((id) => h.entities[id]?.name ?? `${id} (unresolved)`).join(", ")}
                              </span>
                            ) : ["group", "min_max", "template"].includes(entity.platform) ? (
                              <span className="text-muted">Home Assistant did not report members in the entity state.</span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                      <Button tone="ghost" className="mt-2" onClick={() => go({ page: "organize", type: "helpers", id: null })}>
                        Browse helpers
                      </Button>
                    </>
                  )}
                </AuditCard>
                <AuditCard
                  title="Lights"
                  icon={<LampDesk className="size-4 shrink-0 text-accent" aria-hidden />}
                  summary={
                    data.lights.length
                      ? `${reportingLights} of ${data.lights.length} light controls reporting`
                      : "No individual light controls found in this room."
                  }
                >
                  {data.lights.length > 0 && <InventoryRows h={h} rows={data.lights} />}
                </AuditCard>
              </div>
              {data.controls.length > 0 && (
                <details className="rounded-lg border border-line bg-surface p-3 text-xs">
                  <summary className="cursor-pointer rounded font-medium">Other supported controls ({data.controls.length})</summary>
                  <div className="mt-2">
                    <InventoryRows h={h} rows={data.controls} />
                  </div>
                </details>
              )}
            </div>
          </details>
          {assessment && open && data.goals.length > 0 && (
            <details className="rounded-lg border border-line bg-surface px-3 py-2 text-xs">
              <summary className="cursor-pointer rounded font-medium">What to check for each goal</summary>
              <div className="mt-2 grid gap-2">
                {data.goals.map((goal) => {
                  const disabled = inventory.areas[room.id]?.recipePreferences?.[goal.key] === false;
                  const nightSelected = goal.key === "motion_lights" && assessment.choice?.goals.includes("night");
                  const night = !nightSelected
                    ? null
                    : data.nightLights.lights.length === 0
                      ? "For a separate night light, select an existing light control that can be used on its own."
                      : !data.nightLights.lights.some((id) => equipmentIsReporting(h.entities[id], "lights"))
                        ? "The selected night light controls are not reporting. Check their state before relying on them."
                        : null;
                  return (
                    <GoalChecks
                      key={goal.key}
                      h={h}
                      goal={goal}
                      disabled={disabled}
                      open={open}
                      go={go}
                      covered={goal.key === "motion_lights" && inspectLights && hasEnabledMotionLighting(controllers, h)}
                      night={night}
                    />
                  );
                })}
              </div>
            </details>
          )}
        </>
      )}
    </Section>
  );
}
