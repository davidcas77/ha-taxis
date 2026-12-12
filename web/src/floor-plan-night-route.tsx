import { useEffect, useState } from "react";

import type { PlanFloor, PlanRoom } from "../../shared/floor-plan.ts";
import {
  NIGHT_ROUTE_REVIEW_MS,
  NIGHT_ROUTE_SUN,
  nightRouteFields,
  type NightRouteController,
  type NightRouteReviewRequest,
} from "../../shared/night-route-review.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import type { inspectFloor } from "./floor-plan-geometry.ts";
import { NightRouteDraftPanel } from "./floor-plan-night-route-draft.tsx";
import { DEFAULT_NIGHT_ROUTE } from "./floor-plan-night-route-yaml.ts";
import { NightRouteHandover } from "./floor-plan-night-route-handover.tsx";
import { evaluateNightRoute, nightRouteCases, nightRouteLinks, type RuleCoverage, type ShadowPlanStatus } from "./floor-plan-shadow.ts";
import type { Route } from "./route.ts";
import { Button, inputClass } from "./ui.tsx";

type NightRouteProps = {
  h: Hierarchy;
  floor: PlanFloor;
  room: PlanRoom;
  geometry: ReturnType<typeof inspectFloor>;
  channels: ReadonlyMap<string, number>;
  areas: ReadonlyMap<string, number>;
  contacts: ReadonlyMap<string, number>;
  status: ShadowPlanStatus;
  expiresAt: number | null;
  go: (route: Route) => void;
};
type Option = { id: string; label: string };
type Rule = { id: string; routeId?: string; label: string; detail: string; kind: NightRouteController["kind"]; overlapping: boolean };

function RouteSelect({ label, items, selected, pick }: { label: string; items: readonly Option[]; selected: string; pick: (id: string) => void }) {
  return (
    <label className="grid min-w-0 gap-1 text-xs font-medium">
      {label}
      <select className={inputClass} value={selected} onChange={(event) => pick(event.target.value)} disabled={!items.length}>
        <option value="">{items.length ? "Choose a link" : "No verified link"}</option>
        {items.map(({ id, label }) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

function useChosen<T>(items: readonly T[], id: (item: T) => string) {
  const [picked, pick] = useState<string | null>(null);
  const selected = picked ?? (items.length === 1 ? id(items[0]) : "");
  return { selected, pick, item: items.find((item) => id(item) === selected) };
}

const itemId = ({ entityId }: EntityItem) => entityId;
const asOption = ({ name, entityId }: EntityItem): Option => ({ id: entityId, label: `${name} · ${entityId}` });
const readEntity = (h: Hierarchy, id: string) => (Object.hasOwn(h.entities, id) ? h.entities[id] : undefined);

export function NightRoutePanel({ h, floor, room, geometry, channels, areas, contacts, status, expiresAt, go }: NightRouteProps) {
  const links = nightRouteLinks(h, floor, room, geometry, channels, areas, contacts);
  const door = useChosen(links.routes, ({ id }) => id);
  const strip = useChosen(links.strips, itemId);
  const motion = useChosen(links.motion, itemId);
  const illuminance = useChosen(links.illuminance, itemId);
  const main = useChosen(links.otherFixtures, itemId);
  const pause = useChosen(links.pauses, itemId);
  const sensorOption = (item: EntityItem) => ({
    ...asOption(item),
    label: `${asOption(item).label} (${links.placed.has(item.entityId) ? "placed on plan" : "assigned to HA area"})`,
  });
  const from = door.item?.from.areaId ?? "";
  const to = links.destination?.id ?? "";
  const route: NightRouteReviewRequest = {
    from,
    to,
    contact: door.item?.contact.entityId ?? "",
    strip: strip.item?.entityId ?? "",
    motion: motion.item?.entityId ?? "",
    illuminance: illuminance.item?.entityId ?? "",
    main: main.item?.entityId ?? "",
    pause: pause.item?.entityId ?? "",
  };
  const issues: string[] = [];
  if (door.item && !door.item.unique) issues.push("The selected door contact is mapped more than once. Resolve the duplicate contact on the plan.");
  if (floor.haFloorId && (h.areas[from]?.floorId !== floor.haFloorId || h.areas[to]?.floorId !== floor.haFloorId))
    issues.push("At least one linked room is on a different Home Assistant floor.");

  return (
    <details className="grid gap-3 rounded-lg border border-line p-3">
      <summary className="cursor-pointer text-sm font-semibold">Prepare a night route to {room.name}</summary>
      <p className="my-2 text-xs text-muted">Choose the route’s door, lights and sensors. The local shadow test uses simulated inputs.</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <RouteSelect
          label={nightRouteFields.contact.label}
          items={links.routes.map(({ id, from, contact }) => ({ id, label: `${from.name} · ${asOption(contact).label}` }))}
          selected={door.selected}
          pick={door.pick}
        />
        <RouteSelect label={nightRouteFields.strip.label} items={links.strips.map(asOption)} selected={strip.selected} pick={strip.pick} />
        <RouteSelect label={nightRouteFields.motion.label} items={links.motion.map(sensorOption)} selected={motion.selected} pick={motion.pick} />
        <RouteSelect
          label={nightRouteFields.illuminance.label}
          items={links.illuminance.map(sensorOption)}
          selected={illuminance.selected}
          pick={illuminance.pick}
        />
        <RouteSelect label={nightRouteFields.main.label} items={links.otherFixtures.map(asOption)} selected={main.selected} pick={main.pick} />
        <RouteSelect label={nightRouteFields.pause.label} items={links.pauses.map(asOption)} selected={pause.selected} pick={pause.pick} />
      </div>
      {(from || to) && (
        <div className="my-2 flex flex-wrap gap-2">
          {from && <Button onClick={() => go({ page: "areas", sel: { kind: "area", id: from }, tab: "overview" })}>Open {door.item?.from.name}</Button>}
          {to && <Button onClick={() => go({ page: "areas", sel: { kind: "area", id: to }, tab: "overview" })}>Open {room.name}</Button>}
        </div>
      )}
      <ShadowCases
        key={JSON.stringify([h.fetchedAt, route, door.item?.id, door.item?.inverted, status, expiresAt])}
        h={h}
        title={`${door.item?.from.name ?? "Unlinked entry"} → ${room.name}`}
        links={route}
        planIssues={issues}
        contactInverted={door.item?.inverted ?? false}
        status={status}
        expiresAt={expiresAt}
        go={go}
      />
    </details>
  );
}

type Checked = { coverage: Exclude<RuleCoverage, "unchecked">; issues: string[]; rules: Rule[]; expiresAt: number };

function ShadowCases({
  h,
  title,
  links,
  planIssues,
  contactInverted,
  status,
  expiresAt,
  go,
}: {
  h: Hierarchy;
  title: string;
  links: NightRouteReviewRequest;
  planIssues: string[];
  contactInverted: boolean;
  status: ShadowPlanStatus;
  expiresAt: number | null;
  go: (route: Route) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [expired, setExpired] = useState(false);
  const [run, setRun] = useState(false);
  const [policy, setPolicy] = useState(DEFAULT_NIGHT_ROUTE);

  useEffect(() => {
    if (!checked) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, checked.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [checked]);

  const inspectRules = async () => {
    const { from, to, contact, strip, motion, illuminance } = links;
    if (!from || !to || !contact || !strip) return;
    const started = Date.now();
    setBusy(true);
    setChecked(null);
    setExpired(false);
    const [related, review] = await Promise.all([
      api.nightRouteRules({ contact, strip, ...(motion ? { motion } : {}), ...(illuminance ? { illuminance } : {}) }),
      api.nightRouteReview(links),
    ]);
    const rules = new Map<string, Rule>();
    if (related.ok) {
      for (const { id, relatedTo } of related.rules) {
        rules.set(id, {
          id,
          routeId: id,
          kind: "automation",
          label: readEntity(h, id)?.name ?? id,
          detail: `Home Assistant reports links to ${relatedTo.join(", ")}. Check whether the rule acts on the strip.`,
          overlapping: relatedTo.includes(strip),
        });
      }
    }
    if (review.ok) {
      for (const { id, entityId, name, kind } of review.opaque) {
        const key = entityId ?? `${kind}:${id}`;
        const previous = rules.get(key);
        rules.set(key, {
          id: key,
          routeId: entityId ?? undefined,
          kind,
          label: name,
          overlapping: previous?.overlapping ?? false,
          detail: "The configuration is unreadable or has actions whose targets could not be resolved.",
        });
      }
      for (const { id, entityId, name, state, kind } of review.controllers) {
        const key = entityId ?? `${kind}:${id}`;
        const prefix = kind === "automation" ? (state === "on" ? "Enabled. " : state === "off" ? "Off. " : "Enabled state unknown. ") : "";
        rules.set(key, {
          id: key,
          routeId: entityId ?? undefined,
          kind,
          label: name,
          overlapping: true,
          detail: `${prefix}This controller can reach the strip or uses the draft’s automation ID. Compare it before planning a new rule.`,
        });
      }
    }
    const items = [...rules.values()].sort((a, b) => Number(b.overlapping) - Number(a.overlapping));
    const incomplete = !related.ok || related.truncated || !review.ok || review.truncated || review.opaque.length > 0;
    const issues = review.ok ? [...review.issues] : [review.error];
    if (incomplete) issues.push("Controller coverage is incomplete. Check the rules or indirect targets listed below.");
    const coverage = items.some(({ overlapping }) => overlapping) ? "possible overlap" : incomplete ? "unknown" : "none reported";
    setChecked({ coverage, issues, rules: items.slice(0, 30), expiresAt: started + NIGHT_ROUTE_REVIEW_MS });
    setBusy(false);
  };

  const planStatus = status === "current" && expiresAt !== null && Date.now() >= expiresAt ? "stale" : status;
  const blocked = planStatus === "stale" || planStatus === "unavailable";
  const linked = !planIssues.length && Object.values(links).every(Boolean);
  const coverage = checked && !expired && Date.now() < checked.expiresAt ? checked.coverage : "unchecked";
  const issues = [...planIssues];
  if (planStatus === "file") issues.push("Open the connected NeonPlan drawing and verify its revision before exporting YAML.");
  else if (blocked) issues.push("Check the NeonPlan revision again before exporting YAML.");
  for (const [field, { label }] of Object.entries(nightRouteFields)) {
    if (!links[field as keyof NightRouteReviewRequest]) issues.push(`Choose ${label.toLowerCase()} to prepare the route.`);
  }
  if (coverage === "unchecked")
    issues.push(checked ? "The controller check expired. Run Check existing rules again." : "Check existing rules before preparing YAML.");
  if (coverage === "possible overlap") issues.push("Compare or reuse the existing controller. A new automation for this strip would risk overlap.");
  if (checked && coverage !== "unchecked") issues.push(...checked.issues);
  const cases = Object.values(nightRouteCases).map(({ label, input }) => ({ label, ...evaluateNightRoute(planStatus, linked, coverage, input, policy) }));

  return (
    <div className="mt-3 grid gap-2 border-t border-line pt-3">
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || blocked || !links.contact || !links.strip} onClick={() => void inspectRules()}>
          {busy ? "Reading rules…" : "Check existing rules"}
        </Button>
        <Button onClick={() => setRun(true)}>Run shadow test</Button>
      </div>
      {checked && (
        <details className="rounded-md border border-line p-2.5" open={coverage === "possible overlap" || coverage === "unknown"}>
          <summary className="cursor-pointer text-xs font-medium">
            {coverage === "possible overlap"
              ? "Compare existing controllers"
              : coverage === "unknown"
                ? "Review controller coverage"
                : coverage === "unchecked"
                  ? "Previous controller check"
                  : "No controller for this strip reported"}
          </summary>
          {coverage === "possible overlap" && (
            <p className="my-2 text-xs text-muted">
              Open a controller and compare its triggers, conditions and strip action with this route. Reuse it if it already serves the route.
            </p>
          )}
          {checked.rules.length > 0 && (
            <ul className="mt-2 grid gap-2">
              {checked.rules.map(({ id, routeId, label, detail, kind }) => (
                <li key={id} className="min-w-0 text-xs">
                  {routeId ? (
                    <Button onClick={() => go({ page: "organize", type: kind === "automation" ? "automations" : "entities", id: routeId })}>{label}</Button>
                  ) : (
                    <strong>{label}</strong>
                  )}
                  <p className="mt-1 wrap-anywhere text-muted">{detail}</p>
                </li>
              ))}
            </ul>
          )}
        </details>
      )}
      {run && (
        <div className="grid gap-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-xs font-medium">
              Entry window
              <select
                className={inputClass}
                value={policy.windowSeconds}
                onChange={(event) => setPolicy({ ...policy, windowSeconds: Number(event.target.value) })}
              >
                {[10, 20, 30].map((seconds) => (
                  <option key={seconds} value={seconds}>
                    {seconds} seconds
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs font-medium">
              Illuminance below
              <select
                className={inputClass}
                value={policy.luxThreshold}
                onChange={(event) => setPolicy({ ...policy, luxThreshold: Number(event.target.value) })}
              >
                {[10, 20, 30].map((lux) => (
                  <option key={lux} value={lux}>
                    {lux} lx
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" checked={policy.allowAlreadyOpen} onChange={(event) => setPolicy({ ...policy, allowAlreadyOpen: event.target.checked })} />
            Also allow motion after the entry window while the door is still open and recently reported.
          </label>
          <p className="text-xs text-muted">
            {policy.windowSeconds} seconds from opening, below {policy.luxThreshold} lx, with the sun below the horizon. The test only considers turning on the
            selected strip.
          </p>
          {coverage !== "unchecked" && !blocked && links.contact && links.strip && (
            <NightRouteDraftPanel
              key={coverage}
              status={planStatus}
              expiresAt={expiresAt}
              coverage={coverage}
              links={links}
              linked={linked}
              entityName={(id) => readEntity(h, id)?.name ?? id}
              policy={policy}
              adopt={({ windowSeconds, luxThreshold }) => setPolicy({ ...policy, windowSeconds, luxThreshold })}
            />
          )}
          <details className="rounded-md border border-line p-2.5">
            <summary className="cursor-pointer text-xs font-medium">Shadow test results</summary>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {cases.map(({ label, result, reason }) => (
                <div key={label} className="rounded-md border border-line px-2.5 py-2 text-xs">
                  <h3 className="font-semibold">{label}</h3>
                  <p className="mt-1">{result}</p>
                  <p className="mt-1 text-muted">{reason}</p>
                </div>
              ))}
            </div>
          </details>
          <NightRouteHandover
            key={JSON.stringify([checked?.expiresAt, policy])}
            title={title}
            links={links}
            policy={policy}
            contactInverted={contactInverted}
            sun={NIGHT_ROUTE_SUN}
            cases={cases}
            issues={[...new Set(issues)]}
            controllers={checked?.rules.filter(({ overlapping }) => overlapping).map(({ label, detail }) => `${label}. ${detail}`) ?? []}
            expiresAt={Math.min(expiresAt ?? 0, checked?.expiresAt ?? 0)}
          />
        </div>
      )}
    </div>
  );
}
