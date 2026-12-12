import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import { MAX_PLAN_BYTES, PLAN_FRESH_MS, parseNeonPlan, type FloorPlan, type NeonPlanChoice, type PlanFloor, type PlanRoom } from "../../shared/floor-plan.ts";
import { api, getSettingRevision } from "./api.ts";
import { floorViewBox, inspectFloor, roomLabelPoint, type LocatedObject, type LocatedOpening } from "./floor-plan-geometry.ts";
import { inspectPlanLinks } from "./floor-plan-link-audit-data.ts";
import { FloorPlanLinkAudit } from "./floor-plan-link-audit.tsx";
import { NightRoutePanel } from "./floor-plan-night-route.tsx";
import { inspectPlan, roomOpportunities, type RoomOpportunity } from "./floor-plan-opportunities.ts";
import { RoomOpportunities, SelectedRoomOpportunities } from "./floor-plan-room-opportunities.tsx";
import { PlanRoomAutomation } from "./floor-plan-room-planner.tsx";
import { RoomDeviceWalkthrough } from "./floor-plan-room-walkthrough.tsx";
import { useRoomLightControllers } from "./room-reads.ts";
import type { Route } from "./route.ts";
import { useSettings, useTaxisData } from "./state.tsx";
import { Button, inputClass } from "./ui.tsx";

const layers = { sensors: "Placed sensors", circuits: "Lights and circuits", openings: "Openings", links: "Links to verify" };
type Layer = keyof typeof layers;
const initialLayers: Record<Layer, boolean> = { sensors: true, circuits: true, openings: true, links: true };
const sensorRoles = new Set(["motion", "presence", "opening", "illuminance", "temperature", "humidity", "sensor"]);
type PlanView = { name: string; plan: FloorPlan; loadId: number } & (
  { source: "file" } | { source: "ha"; id: string; version: string; checkedAt: number; status: "current" | "stale" | "unavailable" }
);
type Geometry = ReturnType<typeof inspectFloor>;

const readEntity = (h: Hierarchy, id: string | null): EntityItem | undefined => (id && Object.hasOwn(h.entities, id) ? h.entities[id] : undefined);
const readArea = (h: Hierarchy, id: string | null) => (id && Object.hasOwn(h.areas, id) ? h.areas[id] : undefined);
const active = (entity: EntityItem | undefined): entity is EntityItem => Boolean(entity && !entity.disabled && !entity.restored);
const entityStatus = (item: EntityItem | undefined): string => {
  if (!item) return "Entity link missing in Home Assistant";
  if (item.disabled) return "Disabled in Home Assistant";
  if (item.restored) return "Restored entity";
  if (item.state === "unavailable" || item.state === "unknown" || item.state === null) return "State unavailable";
  return "Linked in Home Assistant";
};

export function FloorPlanPanel({
  h,
  go,
  showing,
  sectionRef,
}: {
  h: Hierarchy;
  go: (route: Route) => void;
  showing: boolean;
  sectionRef: (element: HTMLElement | null) => void;
}) {
  const { changes, version, loading, error, busy: changingInventory } = useTaxisData();
  const { inventoryLoaded, inventorySaving, parametersLoaded, parametersSaving } = useSettings();
  const inventoryPending = changes.some(
    ({ kind, op, after }) =>
      ["area", "device", "entity", "floor", "helper"].includes(kind) &&
      (op !== "update" || ["new_entity_id", "area_id", "floor_id", "disabled_by", "device_class", "entities"].some((field) => Object.hasOwn(after, field))),
  );
  const [drawing, setDrawing] = useState<PlanView | null>(null);
  const [floorId, setFloorId] = useState("");
  const [roomId, setRoomId] = useState("");
  const [visible, setVisible] = useState(initialLayers);
  const [problem, setProblem] = useState<string | null>(null);
  const [choices, setChoices] = useState<NeonPlanChoice[] | null>(null);
  const [planId, setPlanId] = useState("");
  const [busy, setBusy] = useState(false);
  const pendingRead = useRef(0);
  const evidenceRef = useRef<HTMLDivElement>(null);
  const routeRef = useRef<HTMLDivElement>(null);
  const walkthroughRef = useRef<HTMLDetailsElement>(null);
  const [expiredRead, setExpiredRead] = useState<string | null>(null);
  const [review, setReview] = useState<{ target: "room" | "route" | "walkthrough" } | null>(null);
  useEffect(() => {
    if (!review) return;
    if (review.target === "walkthrough") {
      const target = walkthroughRef.current;
      if (target) {
        target.open = true;
        target.querySelector("summary")?.focus({ preventScroll: true });
        target.scrollIntoView({ block: "start" });
      }
      return;
    }
    const target = review.target === "route" ? routeRef.current : evidenceRef.current;
    const details = review.target === "route" ? target?.querySelector("details") : undefined;
    if (details) details.open = true;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }, [review]);
  const expiry = drawing?.source === "ha" && drawing.status === "current" ? drawing.checkedAt + PLAN_FRESH_MS : null;
  useEffect(() => {
    if (expiry === null) return;
    const timeout = setTimeout(
      () => {
        setDrawing((item) =>
          item?.source === "ha" && item.status === "current" && item.checkedAt + PLAN_FRESH_MS === expiry ? { ...item, status: "stale" } : item,
        );
      },
      Math.max(0, expiry - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [expiry]);

  const readExpiry = Date.parse(h.fetchedAt) + PLAN_FRESH_MS;
  useEffect(() => {
    if (!drawing || !Number.isFinite(readExpiry) || readExpiry <= Date.now()) return;
    const timer = setTimeout(() => setExpiredRead(h.fetchedAt), readExpiry - Date.now());
    return () => clearTimeout(timer);
  }, [drawing, h.fetchedAt, readExpiry]);

  const plan = drawing?.plan;
  const floor = plan?.floors.find((item) => item.id === floorId);
  const room = floor?.rooms.find((item) => item.id === roomId);
  const reading = useMemo(() => (plan ? inspectPlan(plan) : null), [plan]);
  const opportunities = useMemo(() => (plan && reading ? roomOpportunities(h, plan, reading) : null), [h, plan, reading]);
  const linkAudit = useMemo(
    () =>
      plan && reading && opportunities
        ? inspectPlanLinks(
            h,
            plan,
            reading,
            opportunities.rooms.flatMap(({ rooms }) => rooms),
          )
        : null,
    [h, plan, reading, opportunities],
  );
  const geometry = floor && reading?.floors.get(floor.id);
  const roomEvidence = opportunities?.rooms.find(({ floor }) => floor.id === floorId)?.rooms.find(({ room }) => room.id === roomId);
  const inventoryStale = !Number.isFinite(readExpiry) || Date.now() >= readExpiry || expiredRead === h.fetchedAt;
  const current = Boolean(drawing && (drawing.source === "file" || drawing.status === "current") && !inventoryPending && !inventoryStale && !busy);
  const controllerArea = current && roomEvidence?.mappedLights.size ? (roomEvidence.area?.id ?? null) : null;
  const lightControllers = useRoomLightControllers(controllerArea, h.fetchedAt);
  const planningBlocked =
    busy || loading
      ? "Wait for the current plan and Home Assistant reads to finish."
      : error || inventoryStale
        ? "Refresh Home Assistant before preparing a room automation."
        : inventoryPending || changes.some(({ kind }) => kind === "automation" || kind === "script" || kind === "blueprint")
          ? "Review pending changes before preparing a room automation."
          : !current
            ? "Check the revision or reload the plan before preparing a room automation."
            : null;
  const walkthroughBlocked =
    busy || loading || changingInventory
      ? "Wait for the current plan and Home Assistant reads to finish."
      : error || inventoryStale
        ? "Refresh Home Assistant before reading Recorder."
        : inventoryPending
          ? "Review pending inventory changes before reading Recorder."
          : !current
            ? "Check the revision or reload the plan before reading Recorder."
            : null;
  const auditBlocked = walkthroughBlocked ?? (inventorySaving || parametersSaving ? "Wait for the current settings save to finish." : null);
  const auditScope = JSON.stringify([
    drawing?.loadId,
    h.fetchedAt,
    version,
    auditBlocked,
    inventoryLoaded,
    parametersLoaded,
    getSettingRevision("inventory"),
    getSettingRevision("parameters"),
  ]);

  const chooseFloor = (floor?: PlanFloor) => {
    setFloorId(floor?.id ?? "");
    setRoomId(floor?.rooms[0]?.id ?? "");
    setReview(null);
  };

  const chooseRoom = (id: string) => {
    setRoomId(id);
    setReview(null);
  };

  const reviewRoom = ({ floor, room, routes, strips }: RoomOpportunity) => {
    setFloorId(floor.id);
    setRoomId(room.id);
    setReview({ target: current && routes.length && strips.length ? "route" : "room" });
  };

  const checkRoomDevices = ({ floor, room }: RoomOpportunity) => {
    setFloorId(floor.id);
    setRoomId(room.id);
    setReview({ target: "walkthrough" });
  };

  const findPlans = async () => {
    const request = ++pendingRead.current;
    setBusy(true);
    setProblem(null);
    const result = await api.neonPlanChoices();
    if (request !== pendingRead.current) return;
    setBusy(false);
    if (!result.ok) {
      setProblem(result.error);
      setDrawing((item) => (item?.source === "ha" ? { ...item, status: "unavailable" } : item));
      return;
    }
    setChoices(result.plans);
    if (!result.plans.some(({ id }) => id === planId)) setPlanId(result.plans[0]?.id ?? "");
    setDrawing((item) => {
      if (item?.source !== "ha") return item;
      const match = result.plans.find(({ id }) => id === item.id);
      if (!match) return { ...item, status: "unavailable" };
      return String(match.revision) === item.plan.revision ? { ...item, checkedAt: Date.now(), status: "current" } : { ...item, status: "stale" };
    });
  };

  const loadPlan = async (id: string) => {
    const request = ++pendingRead.current;
    setBusy(true);
    setProblem(null);
    const result = await api.neonPlan(id);
    if (request !== pendingRead.current) return;
    setBusy(false);
    if (!result.ok) {
      setProblem(result.error);
      setDrawing((item) => (item?.source === "ha" && item.id === id ? { ...item, status: "unavailable" } : item));
      return;
    }
    const { snapshot } = result;
    const name = choices?.find((item) => item.id === id)?.name || (id === "main" ? "Main plan" : id);
    const keepFloor = drawing?.source === "ha" && drawing.id === id ? snapshot.plan.floors.find((item) => item.id === floorId) : undefined;
    setDrawing({ source: "ha", id, name, plan: snapshot.plan, version: snapshot.version, status: "current", checkedAt: Date.now(), loadId: request });
    setReview(null);
    if (!keepFloor?.rooms.some((item) => item.id === roomId)) chooseFloor(keepFloor ?? snapshot.plan.floors[0]);
  };

  const ingest = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const request = ++pendingRead.current;
    setProblem(null);
    setBusy(true);
    try {
      if (file.size > MAX_PLAN_BYTES) throw new Error("Choose a NeonPlan JSON export up to 5 MB.");
      const plan = parseNeonPlan(await file.text());
      if (request !== pendingRead.current) return;
      setDrawing({ source: "file", name: file.name, plan, loadId: request });
      chooseFloor(plan.floors[0]);
    } catch (error) {
      if (request === pendingRead.current) setProblem(error instanceof Error ? error.message : "The plan could not be read.");
    } finally {
      if (request === pendingRead.current) setBusy(false);
    }
  };

  const clear = () => {
    pendingRead.current++;
    setDrawing(null);
    setReview(null);
    setProblem(null);
    setBusy(false);
  };

  return (
    <section
      ref={sectionRef}
      id="room-floor-plan"
      tabIndex={-1}
      aria-label="Floor plan"
      className="grid scroll-mt-3 gap-3 rounded-xl border border-line bg-surface p-4"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">Floor plan</h2>
          <p className="mt-1 text-[13px] text-muted">
            Compare NeonPlan 3D room and device links with Home Assistant. You can read a connected plan or open the main plan from an export in this tab.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-xs font-medium">
            Import NeonPlan JSON
            <input disabled={busy} onChange={(event) => void ingest(event)} className={inputClass} type="file" accept=".json,application/json" />
          </label>
          {drawing && <Button onClick={clear}>Clear plan</Button>}
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Button disabled={busy} onClick={() => void findPlans()}>
          {drawing?.source === "ha" ? "Check revision" : "Find Home Assistant plans"}
        </Button>
        {choices && choices.length > 0 && (
          <>
            <label className="grid gap-1 text-xs font-medium">
              Home Assistant plan
              <select disabled={busy} className={inputClass} value={planId} onChange={(event) => setPlanId(event.target.value)}>
                {choices.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name || (id === "main" ? "Main plan" : id)}
                  </option>
                ))}
              </select>
            </label>
            <Button disabled={busy || !planId} onClick={() => void loadPlan(planId)}>
              Load selected plan
            </Button>
          </>
        )}
        {choices?.length === 0 && <span className="text-xs text-muted">No plans found in Home Assistant.</span>}
        {drawing?.source === "ha" && (
          <Button disabled={busy} onClick={() => void loadPlan(drawing.id)}>
            Reload open plan
          </Button>
        )}
        {busy && (
          <span role="status" className="text-xs text-muted">
            Reading plan data…
          </span>
        )}
      </div>
      {drawing?.source === "ha" && (
        <p role="status" className={drawing.status === "current" ? "text-xs text-muted" : "text-xs text-warn"}>
          {drawing.status === "current"
            ? `NeonPlan ${drawing.version} · Revision ${drawing.plan.revision} checked at ${new Date(drawing.checkedAt).toLocaleTimeString()}`
            : drawing.status === "stale"
              ? "The open plan may be out of date. Check its revision or reload it before preparing a route."
              : "Home Assistant could not verify the open plan. The last loaded drawing is still visible."}
        </p>
      )}
      {drawing && !floor && <p className="text-xs text-muted">No floors have been modeled for this plan.</p>}
      {problem && (
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      )}
      {drawing && linkAudit && reading && opportunities && (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <span className="wrap-anywhere font-semibold text-fg">{drawing.name}</span>
            {drawing.plan.exportedAt && (
              <span>
                Exported <time dateTime={drawing.plan.exportedAt}>{new Date(drawing.plan.exportedAt).toLocaleString()}</time>
              </span>
            )}
            {drawing.source === "file" && drawing.plan.revision && <span>Export revision {drawing.plan.revision}</span>}
            {drawing.source === "file" && <span>Imported plan · Live revision unverified</span>}
          </div>
          {showing && (
            <FloorPlanLinkAudit
              key={`link-audit-${drawing.loadId}`}
              audit={linkAudit}
              revision={drawing.plan.revision}
              scope={auditScope}
              blocked={auditBlocked}
              checkDevices={checkRoomDevices}
            />
          )}
          {inventoryPending && (
            <p className="text-xs text-warn">Pending changes may affect the room and entity links. Review those changes before preparing a route.</p>
          )}
          {inventoryStale && <p className="text-xs text-warn">The Home Assistant inventory is out of date. Refresh Taxis before preparing a route.</p>}
          <RoomOpportunities
            key={drawing.loadId}
            rooms={opportunities.rooms.flatMap(({ rooms }) => rooms)}
            outside={opportunities.outside}
            selected={roomEvidence}
            fetchedAt={h.fetchedAt}
            current={current}
            unlocatedOpenings={reading.unlocatedOpenings}
            unlocatedBindings={reading.unlocatedBindings}
            pick={reviewRoom}
            checkDevices={checkRoomDevices}
            go={go}
          />
        </>
      )}
      {drawing && reading && floor && geometry && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-xs font-medium">
              Plan floor
              <select
                value={floor.id}
                className={inputClass}
                onChange={(event) => {
                  const next = drawing.plan.floors.find((item) => item.id === event.target.value);
                  if (next) chooseFloor(next);
                }}
              >
                {drawing.plan.floors.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            {!!floor.rooms.length && (
              <label className="grid gap-1 text-xs font-medium">
                Plan room
                <select className={inputClass} value={roomId} onChange={(event) => chooseRoom(event.target.value)}>
                  {floor.rooms.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <fieldset className="flex flex-wrap gap-2">
              <legend className="sr-only">Plan layers</legend>
              {(Object.keys(layers) as Layer[]).map((layer) => (
                <label key={layer} className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs">
                  <input
                    type="checkbox"
                    checked={visible[layer]}
                    onChange={(event) => setVisible((previous) => ({ ...previous, [layer]: event.target.checked }))}
                  />
                  {layers[layer]}
                </label>
              ))}
            </fieldset>
          </div>
          {floor.haFloorId && !h.floors.some(({ id }) => id === floor.haFloorId) && (
            <p className="text-xs text-warn">This floor link needs review in Home Assistant.</p>
          )}
          <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(17rem,1fr)]">
            <div className="min-w-0">
              <PlanDrawing
                h={h}
                floor={floor}
                geometry={geometry}
                channels={reading.channels}
                areaLinks={reading.areas}
                visible={visible}
                picked={roomId}
                pick={chooseRoom}
              />
              <p className="mt-2 text-xs text-muted">
                The drawing shows connections suggested by geometry. A linked contact has its own state and does not establish direction or occupancy.
              </p>
              {geometry.openings.some(({ geometry }) => geometry === "Unplaced") && (
                <details className="mt-2 text-xs text-warn">
                  <summary className="cursor-pointer">Openings with unconfirmed placement</summary>
                  <ul className="mt-1 grid gap-1">
                    {geometry.openings
                      .filter(({ geometry }) => geometry === "Unplaced")
                      .map(({ opening }) => (
                        <li key={opening.id}>
                          {opening.kind}
                          {opening.signals.length ? ` (${opening.signals.map(({ entityId }) => entityId).join(", ")})` : ""}
                        </li>
                      ))}
                  </ul>
                </details>
              )}
              {geometry.objects.some(({ object, roomIds }) => object.entityId && roomIds.length !== 1) && (
                <details className="mt-2 text-xs text-warn">
                  <summary className="cursor-pointer">Object bindings with unconfirmed room</summary>
                  <ul className="mt-1 grid gap-1">
                    {geometry.objects
                      .filter(({ object, roomIds }) => object.entityId && roomIds.length !== 1)
                      .map(({ object, roomIds }) => (
                        <li key={object.id}>
                          {object.name} ({object.entityId}), {roomIds.length ? "overlapping rooms" : "outside mapped room polygons"}
                        </li>
                      ))}
                  </ul>
                </details>
              )}
            </div>
            {room && roomEvidence && (
              <div ref={evidenceRef} tabIndex={-1} className="min-w-0 scroll-mt-3">
                <RoomCoverage h={h} floor={floor} room={room} geometry={geometry} channels={reading.channels} visible={visible} go={go}>
                  {showing && (
                    <RoomDeviceWalkthrough
                      key={JSON.stringify(["walkthrough", drawing.loadId, floor.id, room.id])}
                      sectionRef={walkthroughRef}
                      scope={JSON.stringify([h.fetchedAt, version, walkthroughBlocked])}
                      h={h}
                      plan={drawing.plan}
                      reading={reading}
                      item={roomEvidence}
                      blocked={walkthroughBlocked}
                    />
                  )}
                  <PlanRoomAutomation
                    key={JSON.stringify(["planner", drawing.loadId, floor.id, roomId])}
                    h={h}
                    item={roomEvidence}
                    reading={reading}
                    lightControllers={lightControllers}
                    blocked={planningBlocked}
                    changesVersion={version}
                    go={go}
                  />
                  <SelectedRoomOpportunities h={h} item={roomEvidence} readRules={controllerArea !== null} result={lightControllers} go={go} />
                </RoomCoverage>
              </div>
            )}
          </div>
          {roomEvidence && (
            <div ref={routeRef} tabIndex={-1} className="min-w-0 scroll-mt-3">
              <NightRoutePanel
                key={JSON.stringify([drawing.loadId, floor.id, roomId])}
                h={h}
                evidence={roomEvidence}
                current={current}
                inventoryPending={inventoryPending}
                inventoryStale={inventoryStale}
                changesVersion={version}
                status={drawing.source === "file" ? "file" : drawing.status}
                expiresAt={expiry}
                readExpiry={readExpiry}
                go={go}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}

function objectTone({ object, roomIds }: LocatedObject, h: Hierarchy, channels: ReadonlyMap<string, number>, visible: Record<Layer, boolean>) {
  const item = readEntity(h, object.entityId);
  if (visible.links && (!active(item) || roomIds.length !== 1) && (object.fixture || Boolean(object.entityId))) return "fill-warn";
  if (visible.sensors && item && sensorRoles.has(item.role)) return "fill-on";
  if (visible.circuits && (object.fixture || item?.role === "light")) return (channels.get(object.entityId ?? "") ?? 0) > 1 ? "fill-accent" : "fill-muted";
  return null;
}

function PlanDrawing({
  h,
  floor,
  geometry,
  channels,
  areaLinks,
  visible,
  picked,
  pick,
}: {
  h: Hierarchy;
  floor: PlanFloor;
  geometry: Geometry;
  channels: ReadonlyMap<string, number>;
  areaLinks: ReadonlyMap<string, number>;
  visible: Record<Layer, boolean>;
  picked: string;
  pick: (id: string) => void;
}) {
  const points = [...floor.rooms.flatMap((room) => room.points), ...floor.walls.flatMap(({ a, b }) => [a, b])];
  if (!points.length) return <p className="text-sm text-muted">No room geometry was exported for this floor.</p>;
  const box = floorViewBox(points);
  const labelSize = Math.min(0.66, Math.max(box[2], box[3]) / 34);
  return (
    <svg
      aria-label={`Interactive plan of ${floor.name}`}
      viewBox={box.join(" ")}
      className="block h-auto max-h-[34rem] min-h-44 w-full rounded-lg border border-line bg-sunken"
    >
      {floor.rooms.map((room) => {
        const area = readArea(h, room.areaId);
        const issue = visible.links && (!area || (areaLinks.get(area.id) ?? 0) > 1);
        return (
          <polygon
            key={room.id}
            role="button"
            tabIndex={0}
            aria-label={room.name}
            aria-pressed={room.id === picked}
            onClick={() => pick(room.id)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              pick(room.id);
            }}
            points={room.points.map((point) => point.join(",")).join(" ")}
            style={{ outline: "none" }}
            className={`cursor-pointer stroke-1 hover:fill-accent-soft focus:stroke-accent focus:stroke-[3px] ${room.id === picked ? "fill-accent-soft stroke-accent" : issue ? "fill-warn/10 stroke-warn" : "fill-surface stroke-line"}`}
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
      <g pointerEvents="none">
        {floor.walls.map(({ id, a, b }) => (
          <line key={id} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className="stroke-muted stroke-1" vectorEffect="non-scaling-stroke" />
        ))}
        {geometry.shared.map((edge, index) =>
          edge.kind === "Shared wall" ? null : (
            <line
              key={index}
              x1={edge.a[0]}
              y1={edge.a[1]}
              x2={edge.b[0]}
              y2={edge.b[1]}
              className={`stroke-2 ${edge.kind === "Open passage" ? "stroke-on" : "stroke-warn"}`}
              strokeDasharray="5 3"
              vectorEffect="non-scaling-stroke"
            />
          ),
        )}
        {visible.openings &&
          geometry.openings.map(({ opening, span, geometry: location }) => {
            if (!span) return null;
            const linked = opening.signals.some((signal) => active(readEntity(h, signal.entityId)));
            const warn = visible.links && (location === "Ambiguous" || geometry.overlappingOpenings.has(opening.id) || !linked);
            return (
              <line
                key={opening.id}
                x1={span.a[0]}
                y1={span.a[1]}
                x2={span.b[0]}
                y2={span.b[1]}
                className={`stroke-[5px] ${warn ? "stroke-warn" : opening.kind === "Window" ? "stroke-muted" : "stroke-accent"}`}
                strokeDasharray={opening.kind === "Sliding door" ? "4 2" : undefined}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        {geometry.objects.map((item) => {
          const tone = objectTone(item, h, channels, visible);
          if (!tone || item.roomIds.length === 0) return null;
          const [x, y] = item.object.point;
          return (
            <circle key={item.object.id} cx={x} cy={y} r={labelSize * 0.18} className={`${tone} stroke-surface stroke-1`} vectorEffect="non-scaling-stroke" />
          );
        })}
      </g>
      <g pointerEvents="none" aria-hidden="true">
        {floor.rooms.map((room) => {
          const [x, y] = roomLabelPoint(room);
          return (
            <text
              key={room.id}
              x={x}
              y={y}
              fontSize={labelSize}
              dominantBaseline="middle"
              textAnchor="middle"
              paintOrder="stroke"
              strokeWidth={labelSize * 0.22}
              strokeLinejoin="round"
              className="fill-current stroke-sunken font-semibold"
            >
              {room.name}
            </text>
          );
        })}
      </g>
    </svg>
  );
}

function openingDetails(location: LocatedOpening, room: PlanRoom, floor: PlanFloor): string {
  if (location.geometry === "Unplaced") return "Placement needs review";
  if (location.geometry === "Ambiguous") return "Room boundary needs review";
  const other = floor.rooms.find(({ id }) => id !== room.id && location.roomIds.includes(id));
  if (!other) return "Other side unconfirmed";
  return location.opening.kind === "Window" ? `Faces ${other.name}` : `Connects to ${other.name}`;
}

function RoomCoverage({
  h,
  floor,
  room,
  geometry,
  channels,
  visible,
  go,
  children,
}: {
  h: Hierarchy;
  floor: PlanFloor;
  room: PlanRoom;
  geometry: Geometry;
  channels: ReadonlyMap<string, number>;
  visible: Record<Layer, boolean>;
  go: (route: Route) => void;
  children: ReactNode;
}) {
  const area = readArea(h, room.areaId);
  const openings = geometry.openings.filter(({ roomIds }) => roomIds.includes(room.id));
  const objects = geometry.objects.filter(({ roomIds }) => roomIds.includes(room.id));
  const neighbors = new Map<string, Set<string>>();
  for (const shared of geometry.shared) {
    if (!shared.rooms.includes(room.id)) continue;
    const other = shared.rooms[0] === room.id ? shared.rooms[1] : shared.rooms[0];
    const kinds = neighbors.get(other) ?? new Set<string>();
    kinds.add(shared.kind);
    neighbors.set(other, kinds);
  }
  return (
    <div className="grid content-start gap-3 rounded-lg border border-line p-3" aria-label="Selected room coverage">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{room.name}</h3>
        {area && <Button onClick={() => go({ page: "guide", areaId: area.id })}>Open room</Button>}
      </div>
      <p className="text-xs text-muted">
        {area ? `Home Assistant area ${area.name}` : room.areaId ? `Area link ${room.areaId} needs review` : "Area link needed"}
      </p>
      {children}
      {!!neighbors.size && (
        <div>
          <h4 className="text-sm font-medium">Room boundaries</h4>
          <ul className="mt-1 grid gap-1 text-xs text-muted">
            {[...neighbors].map(([id, kinds]) => (
              <li key={id}>
                {floor.rooms.find((item) => item.id === id)?.name} ({[...kinds].join(", ")})
              </li>
            ))}
          </ul>
        </div>
      )}
      {visible.openings && (
        <div>
          <h4 className="text-sm font-medium">Openings</h4>
          {openings.length ? (
            <ul className="mt-1 divide-y divide-line">
              {openings.map((location) => (
                <li key={location.opening.id} className="py-1.5 text-xs">
                  <p className="font-medium">
                    {location.opening.kind} (
                    {geometry.overlappingOpenings.has(location.opening.id) ? "Overlapping opening spans" : openingDetails(location, room, floor)})
                  </p>
                  {location.opening.signals.map(({ kind, entityId }) => {
                    const entity = readEntity(h, entityId);
                    return (
                      <p key={`${kind}:${entityId}`} className={active(entity) ? "break-all text-muted" : "break-all text-warn"}>
                        {kind} {entity?.name ?? entityId} ({entityStatus(entity)})
                      </p>
                    );
                  })}
                  {visible.links && !location.opening.signals.some(({ kind }) => kind === "Contact" || kind === "Tilt") && (
                    <p className="text-warn">Contact or tilt link absent in export</p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted">No opening spans intersect this room.</p>
          )}
        </div>
      )}
      {(visible.circuits || visible.sensors || visible.links) && (
        <div>
          <h4 className="text-sm font-medium">Object and channel links</h4>
          <ul className="mt-1 max-h-60 divide-y divide-line overflow-auto">
            {objects.flatMap((item) => {
              const { object, roomIds } = item;
              if (!objectTone(item, h, channels, visible)) return [];
              const entity = readEntity(h, object.entityId);
              const shareCount = channels.get(object.entityId ?? "") ?? 0;
              const registeredArea = entity && readArea(h, entity.areaId);
              return [
                <li key={object.id} className="py-1.5 text-xs">
                  <p className="font-medium">
                    {object.name}
                    {entity && <> ({entity.name})</>}
                  </p>
                  <p className={active(entity) ? "break-all text-muted" : "break-all text-warn"}>
                    {object.entityId ? `${object.entityId} (${entityStatus(entity)})` : "No entity link in export"}
                    {shareCount > 1 && `. ${shareCount} mapped positions share this channel.`}
                  </p>
                  {roomIds.length > 1 && <p className="text-warn">Position overlaps multiple rooms.</p>}
                  {registeredArea && area && registeredArea.id !== area.id && (
                    <p className="text-muted">Home Assistant assigns this entity to {registeredArea.name}.</p>
                  )}
                </li>,
              ];
            })}
          </ul>
          {visible.sensors &&
            !objects.some(({ object }) => {
              const item = readEntity(h, object.entityId);
              return item && sensorRoles.has(item.role);
            }) && <p className="text-xs text-muted">No linked sensor positions in this room.</p>}
        </div>
      )}
    </div>
  );
}
