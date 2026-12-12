import { useEffect, useState } from "react";

import {
  NIGHT_ROUTE_REVIEW_MS,
  NIGHT_ROUTE_SUN,
  nightRouteFields,
  type NightRouteController,
  type NightRouteReviewRequest,
} from "../../shared/night-route-review.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import { NightRouteDraftPanel } from "./floor-plan-night-route-draft.tsx";
import { NightRouteHistory } from "./floor-plan-night-route-history.tsx";
import { DEFAULT_NIGHT_ROUTE } from "./floor-plan-night-route-yaml.ts";
import { NightRouteHandover } from "./floor-plan-night-route-handover.tsx";
import { pauseOptions, planEntity, type RoomOpportunity } from "./floor-plan-opportunities.ts";
import { evaluateNightRoute, nightRouteCases, type RuleCoverage, type ShadowPlanStatus } from "./floor-plan-shadow.ts";
import type { Route } from "./route.ts";
import { Button, inputClass } from "./ui.tsx";

type NightRouteProps = {
  h: Hierarchy;
  evidence: RoomOpportunity;
  current: boolean;
  inventoryPending: boolean;
  inventoryStale: boolean;
  changesVersion: string;
  status: ShadowPlanStatus;
  expiresAt: number | null;
  readExpiry: number;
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

function useChosen<T>(items: readonly T[], id: (item: T) => string, suggested: string) {
  const [picked, pick] = useState<string | null>(null);
  const item = items.find((item) => id(item) === (picked ?? suggested));
  return { selected: item ? id(item) : "", pick, item };
}

const itemId = ({ entityId }: EntityItem) => entityId;
const asOption = ({ name, entityId }: EntityItem): Option => ({ id: entityId, label: `${name} · ${entityId}` });
const recorderOnly = ({ id, label }: Option): Option => ({ id, label: `${label} · Recorder only` });
const routeOptions = <T,>(live: readonly T[], history: readonly T[], option: (item: T) => Option) => [
  ...live.map(option),
  ...history.map((item) => recorderOnly(option(item))),
];
const sensorId = ({ entity }: RoomOpportunity["motion"][number]) => entity.entityId;

export function NightRoutePanel({
  h,
  evidence,
  current,
  inventoryPending,
  inventoryStale,
  changesVersion,
  status,
  expiresAt,
  readExpiry,
  go,
}: NightRouteProps) {
  const { room, area, routes, strips, motion: motions, lux, main: mainLights, suggested, historyOnly } = evidence;
  const pauses = pauseOptions(h, area, true);
  const pauseReports = ({ state }: EntityItem) => state === "on" || state === "off";
  const suggestedId = (field: keyof typeof suggested) => (current ? suggested[field] : "");
  const door = useChosen([...routes, ...historyOnly.routes], ({ id }) => id, suggestedId("contact"));
  const strip = useChosen([...strips, ...historyOnly.strips], itemId, suggestedId("strip"));
  const motion = useChosen([...motions, ...historyOnly.motion], sensorId, suggestedId("motion"));
  const illuminance = useChosen([...lux, ...historyOnly.lux], sensorId, suggestedId("illuminance"));
  const main = useChosen([...mainLights, ...historyOnly.main], itemId, "");
  const pause = useChosen(pauses, itemId, "");
  const doorOption = ({ id, from, contact }: (typeof routes)[number]) => ({ id, label: `${from.name} · ${asOption(contact).label}` });
  const sensorOption = ({ entity, placed }: (typeof motions)[number]) => ({
    ...asOption(entity),
    label: `${asOption(entity).label} (${placed ? "placed on plan" : "HA area only"})`,
  });
  const from = door.item?.from.areaId ?? "";
  const to = area?.id ?? "";
  const route: NightRouteReviewRequest = {
    from,
    to,
    contact: door.item?.contact.entityId ?? "",
    strip: strip.item?.entityId ?? "",
    motion: motion.selected,
    illuminance: illuminance.selected,
    main: main.item?.entityId ?? "",
    pause: pause.item?.entityId ?? "",
  };
  const selectedIds = [route.contact, route.strip, route.motion, route.illuminance, route.main, route.pause].filter(Boolean);
  const issues = new Set(selectedIds).size !== selectedIds.length ? ["Choose distinct entities for each signal."] : [];
  const hiddenLinks = selectedIds.some((id) => planEntity(h, id)?.hidden === true);
  const historyOnlySelected =
    historyOnly.routes.some(({ id }) => id === door.selected) ||
    historyOnly.strips.some(({ entityId }) => entityId === strip.selected) ||
    historyOnly.motion.some(({ entity }) => entity.entityId === motion.selected) ||
    historyOnly.lux.some(({ entity }) => entity.entityId === illuminance.selected) ||
    historyOnly.main.some(({ entityId }) => entityId === main.selected) ||
    Boolean(pause.item && !pauseReports(pause.item));

  return (
    <details className="grid gap-3 rounded-lg border border-line p-3">
      <summary className="cursor-pointer text-sm font-semibold">Prepare a night route to {room.name}</summary>
      <p className="my-2 text-xs text-muted">
        Review the links supported by the drawing and Home Assistant. Choose the main light and pause helper yourself, and confirm the physical controls before
        using the route.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <RouteSelect
          label={nightRouteFields.contact.label}
          items={routeOptions(routes, historyOnly.routes, doorOption)}
          selected={door.selected}
          pick={door.pick}
        />
        <RouteSelect
          label={nightRouteFields.strip.label}
          items={routeOptions(strips, historyOnly.strips, asOption)}
          selected={strip.selected}
          pick={strip.pick}
        />
        <RouteSelect
          label={nightRouteFields.motion.label}
          items={routeOptions(motions, historyOnly.motion, sensorOption)}
          selected={motion.selected}
          pick={motion.pick}
        />
        <RouteSelect
          label={nightRouteFields.illuminance.label}
          items={routeOptions(lux, historyOnly.lux, sensorOption)}
          selected={illuminance.selected}
          pick={illuminance.pick}
        />
        <RouteSelect
          label={nightRouteFields.main.label}
          items={routeOptions(mainLights, historyOnly.main, asOption)}
          selected={main.selected}
          pick={main.pick}
        />
        <RouteSelect
          label={nightRouteFields.pause.label}
          items={pauses.map((entity) => (pauseReports(entity) ? asOption(entity) : recorderOnly(asOption(entity))))}
          selected={pause.selected}
          pick={pause.pick}
        />
      </div>
      {(from || to) && (
        <div className="my-2 flex flex-wrap gap-2">
          {from && <Button onClick={() => go({ page: "areas", sel: { kind: "area", id: from }, tab: "overview" })}>Open {door.item?.from.name}</Button>}
          {to && <Button onClick={() => go({ page: "areas", sel: { kind: "area", id: to }, tab: "overview" })}>Open {room.name}</Button>}
        </div>
      )}
      <ShadowCases
        key={JSON.stringify([h.fetchedAt, route, door.item?.id, door.item?.inverted, status, expiresAt, current, changesVersion])}
        h={h}
        title={`${door.item?.from.name ?? "Unlinked entry"} → ${room.name}`}
        links={route}
        planIssues={issues}
        historyOnlySelected={historyOnlySelected}
        hiddenLinks={hiddenLinks}
        contactInverted={door.item?.inverted ?? false}
        current={current}
        inventoryPending={inventoryPending}
        inventoryStale={inventoryStale}
        status={status}
        expiresAt={expiresAt}
        readExpiry={readExpiry}
        go={go}
      />
    </details>
  );
}

type Checked = { coverage: Exclude<RuleCoverage, "unchecked">; issues: string[]; signalsValid: boolean; rules: Rule[]; expiresAt: number };

function ShadowCases({
  h,
  title,
  links,
  planIssues,
  historyOnlySelected,
  hiddenLinks,
  contactInverted,
  current,
  inventoryPending,
  inventoryStale,
  status,
  expiresAt,
  readExpiry,
  go,
}: {
  h: Hierarchy;
  title: string;
  links: NightRouteReviewRequest;
  planIssues: string[];
  historyOnlySelected: boolean;
  hiddenLinks: boolean;
  contactInverted: boolean;
  current: boolean;
  inventoryPending: boolean;
  inventoryStale: boolean;
  status: ShadowPlanStatus;
  expiresAt: number | null;
  readExpiry: number;
  go: (route: Route) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [expired, setExpired] = useState(false);
  const [run, setRun] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [policy, setPolicy] = useState(DEFAULT_NIGHT_ROUTE);

  useEffect(() => {
    if (!checked) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, checked.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [checked]);

  const inspectRules = async () => {
    const { from, to, contact, strip, motion, illuminance } = links;
    if (!from || !to || !contact || !strip || historyOnlySelected) return;
    const started = Date.now();
    if (!current || started >= readExpiry || (expiresAt !== null && started >= expiresAt)) return;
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
          label: planEntity(h, id)?.name ?? id,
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
    setChecked({ coverage, issues, signalsValid: review.ok && !review.issues.length, rules: items.slice(0, 30), expiresAt: started + NIGHT_ROUTE_REVIEW_MS });
    setBusy(false);
  };

  const planStatus = status === "current" && expiresAt !== null && Date.now() >= expiresAt ? "stale" : status;
  const blocked = !current || Date.now() >= readExpiry || planStatus === "stale" || planStatus === "unavailable";
  const coverage = checked && !expired && Date.now() < checked.expiresAt ? checked.coverage : "unchecked";
  const allLinks = !planIssues.length && Object.values(links).every(Boolean);
  const linked = allLinks && !historyOnlySelected && (coverage === "unchecked" || checked?.signalsValid === true);
  const historyBlocked = inventoryPending
    ? "Resolve pending Changes that affect the route before reading Recorder."
    : blocked
      ? "Refresh the inventory and check the drawing before reading Recorder."
      : (planIssues[0] ??
        (hiddenLinks
          ? "Choose visible Home Assistant entities before reading Recorder."
          : allLinks
            ? null
            : "Choose the six route links before reading Recorder."));
  const liveIssue = historyOnlySelected ? "Recorder-only links need a usable current state before live review or YAML preparation." : null;
  const issues = [...planIssues];
  if (liveIssue) issues.push(liveIssue);
  if (inventoryPending) issues.push("Pending Changes may affect this route. Review them and check the route again.");
  if (inventoryStale) issues.push("Refresh the Home Assistant inventory before preparing the route.");
  if (planStatus === "file") issues.push("Open the connected NeonPlan drawing and verify its revision before exporting YAML.");
  else if (planStatus !== "current") issues.push("Check the NeonPlan revision again before exporting YAML.");
  for (const [field, { label }] of Object.entries(nightRouteFields)) {
    if (!links[field as keyof NightRouteReviewRequest]) issues.push(`Choose ${label.toLowerCase()} to prepare the route.`);
  }
  if (coverage === "unchecked")
    issues.push(checked ? "The controller check expired. Run Check existing rules again." : "Check existing rules before preparing YAML.");
  if (coverage === "possible overlap") issues.push("Compare or reuse the existing controller. A new automation for this strip would risk overlap.");
  if (checked && coverage !== "unchecked") issues.push(...checked.issues);
  const cases = Object.values(nightRouteCases).map(({ label, input }) => ({
    label,
    ...evaluateNightRoute(planStatus, linked && !blocked, coverage, input, policy),
  }));

  return (
    <div className="mt-3 grid gap-2 border-t border-line pt-3">
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy || blocked || historyOnlySelected || planIssues.length > 0 || !links.contact || !links.strip}
          onClick={() => void inspectRules()}
        >
          {busy ? "Reading rules…" : "Check existing rules"}
        </Button>
        <Button onClick={() => setRun(true)}>Run shadow test</Button>
        <Button aria-expanded={showHistory} onClick={() => setShowHistory(!showHistory)}>
          Check recorded entries
        </Button>
      </div>
      {liveIssue && <p className="text-xs text-muted">{liveIssue}</p>}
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
      {(run || showHistory) && (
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
            {policy.windowSeconds} seconds from opening, below {policy.luxThreshold} lx, with the sun below the horizon. The route only considers turning on the
            selected strip.
          </p>
        </div>
      )}
      {showHistory && (
        <NightRouteHistory
          links={links}
          policy={policy}
          contactInverted={contactInverted}
          expiresAt={Math.min(readExpiry, expiresAt ?? Infinity)}
          blockedReason={historyBlocked}
        />
      )}
      {run && (
        <div className="grid gap-2">
          {coverage !== "unchecked" && checked?.signalsValid && !blocked && !historyOnlySelected && links.contact && links.strip && (
            <NightRouteDraftPanel
              key={coverage}
              status={planStatus}
              expiresAt={Math.min(readExpiry, expiresAt ?? Infinity, checked?.expiresAt ?? Infinity)}
              coverage={coverage}
              links={links}
              linked={linked}
              entityName={(id) => planEntity(h, id)?.name ?? id}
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
            expiresAt={Math.min(readExpiry, expiresAt ?? 0, checked?.expiresAt ?? 0)}
          />
        </div>
      )}
    </div>
  );
}
