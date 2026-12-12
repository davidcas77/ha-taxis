import { useState } from "react";

import type { PlanFloor, PlanRoom } from "../../shared/floor-plan.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import type { inspectFloor } from "./floor-plan-geometry.ts";
import { evaluateNightRoute, nightRouteCases, nightRouteLinks, type RuleCoverage, type ShadowPlanStatus } from "./floor-plan-shadow.ts";
import { NightRouteDraftPanel } from "./floor-plan-night-route-draft.tsx";
import type { Route } from "./route.ts";
import { Button, inputClass } from "./ui.tsx";

type NightRouteProps = {
  h: Hierarchy;
  floor: PlanFloor;
  room: PlanRoom;
  geometry: ReturnType<typeof inspectFloor>;
  channels: ReadonlyMap<string, number>;
  areas: ReadonlyMap<string, number>;
  status: ShadowPlanStatus;
  expiresAt: number | null;
  go: (route: Route) => void;
};
type Option = { id: string; label: string };
type Rule = { id: string; label: string; detail: string; possible: boolean };

function RouteSelect({ label, items, selected, pick }: { label: string; items: readonly Option[]; selected: string; pick: (id: string) => void }) {
  return (
    <label className="grid gap-1 text-xs font-medium">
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

export function NightRoutePanel({ h, floor, room, geometry, channels, areas, status, expiresAt, go }: NightRouteProps) {
  const links = nightRouteLinks(h, floor, room, geometry, channels, areas);
  const door = useChosen(links.routes, ({ id }) => id);
  const strip = useChosen(links.strips, itemId);
  const motion = useChosen(links.motion, itemId);
  const illuminance = useChosen(links.illuminance, itemId);
  const sensorOption = (item: EntityItem) => ({
    ...asOption(item),
    label: `${asOption(item).label} (${links.placed.has(item.entityId) ? "placed on plan" : "assigned to HA area"})`,
  });
  const from = door.item?.from.areaId;
  const to = links.destination?.id;

  return (
    <details className="grid gap-3 rounded-lg border border-line p-3">
      <summary className="cursor-pointer text-sm font-semibold">Prepare a night route to {room.name}</summary>
      <p className="my-2 text-xs text-muted">
        Review a strip-only route using the mapped door and destination lights. The shadow test uses simulated inputs and keeps the existing lighting state when
        evidence is uncertain.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <RouteSelect
          label="Entry door contact"
          items={links.routes.map(({ id, from, contact }) => ({ id, label: `${from.name} · ${asOption(contact).label}` }))}
          selected={door.selected}
          pick={door.pick}
        />
        <RouteSelect label="Destination strip" items={links.strips.map(asOption)} selected={strip.selected} pick={strip.pick} />
        <RouteSelect label="Destination motion" items={links.motion.map(sensorOption)} selected={motion.selected} pick={motion.pick} />
        <RouteSelect label="Destination illuminance" items={links.illuminance.map(sensorOption)} selected={illuminance.selected} pick={illuminance.pick} />
      </div>
      {(from || to) && (
        <div className="my-2 flex flex-wrap gap-2">
          {from && <Button onClick={() => go({ page: "areas", sel: { kind: "area", id: from }, tab: "overview" })}>Open {door.item?.from.name}</Button>}
          {to && <Button onClick={() => go({ page: "areas", sel: { kind: "area", id: to }, tab: "overview" })}>Open {room.name}</Button>}
        </div>
      )}
      <p className="my-2 text-xs text-muted">
        {links.otherFixtures.length
          ? `Other mapped controls left unchanged include ${[...new Set(links.otherFixtures.map(({ name }) => name))].join(", ")}.`
          : "Confirm what controls the main light and the pause or manual override before using this route."}
      </p>
      <ShadowCases
        key={JSON.stringify([from, to, door.item?.id, door.item?.contact.entityId, strip.selected, motion.selected, illuminance.selected, status, expiresAt])}
        h={h}
        areaId={to}
        links={{ contact: door.item?.contact.entityId, strip: strip.item?.entityId, motion: motion.item?.entityId, illuminance: illuminance.item?.entityId }}
        status={status}
        expiresAt={expiresAt}
        go={go}
      />
    </details>
  );
}

type Signals = { contact?: string; strip?: string; motion?: string; illuminance?: string };

function ShadowCases({
  h,
  areaId,
  links,
  status,
  expiresAt,
  go,
}: {
  h: Hierarchy;
  areaId?: string;
  links: Signals;
  status: ShadowPlanStatus;
  expiresAt: number | null;
  go: (route: Route) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [rules, setRules] = useState<Rule[]>([]);
  const [coverage, setCoverage] = useState<RuleCoverage>("unchecked");
  const [evidence, setEvidence] = useState("");
  const [run, setRun] = useState(false);

  const inspectRules = async () => {
    const { contact, strip, motion, illuminance } = links;
    if (!areaId || !contact || !strip) return;
    setBusy(true);
    const [related, controllers] = await Promise.all([
      api.nightRouteRules({ contact, strip, ...(motion ? { motion } : {}), ...(illuminance ? { illuminance } : {}) }),
      api.roomLightControllers(areaId),
    ]);
    const results = new Map<string, Rule>();
    if (related.ok) {
      for (const { id, relatedTo } of related.rules) {
        const item = Object.hasOwn(h.entities, id) ? h.entities[id] : undefined;
        results.set(id, {
          id,
          label: item?.name ?? id,
          detail: `${item?.state === "off" || item?.disabled ? "Disabled in registry snapshot" : item?.state === "on" ? "Enabled in registry snapshot" : "Enabled state unknown"}. HA reports links to ${relatedTo.join(", ")}.`,
          possible: item?.state !== "off" && !item?.disabled,
        });
      }
    }
    if (controllers.ok) {
      for (const { entityId, id, name, lights } of controllers.controllers) {
        if (!lights.includes(strip)) continue;
        const key = entityId ?? id;
        results.set(key, { id: key, label: name, detail: "Enabled controller can reach this strip. Confirm the trigger and conditions.", possible: true });
      }
    }
    const items = [...results.values()];
    const partial = !related.ok || Boolean(related.ok && related.truncated) || !controllers.ok || Boolean(controllers.ok && controllers.unreadable);
    setRules(items.slice(0, 30));
    setCoverage(items.some(({ possible }) => possible) ? "possible overlap" : partial ? "unknown" : "none reported");
    setEvidence(
      partial
        ? "Coverage is incomplete. Some rules, scripts, or links could not be inspected."
        : "This check covers reported relationships and readable light targets. Templates, indirect actions, and physical control wiring may still require review.",
    );
    setBusy(false);
  };

  const planStatus = status === "current" && expiresAt !== null && Date.now() >= expiresAt ? "stale" : status;
  const blocked = planStatus === "stale" || planStatus === "unavailable";
  const linked = Boolean(links.contact && links.strip && links.motion && links.illuminance && areaId);
  return (
    <div className="mt-3 grid gap-2 border-t border-line pt-3">
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || blocked || !links.contact || !links.strip} onClick={() => void inspectRules()}>
          {busy ? "Reading rules…" : "Check existing rules"}
        </Button>
        <Button onClick={() => setRun(true)}>Run shadow test</Button>
      </div>
      {evidence && <p className="text-xs text-muted">{evidence}</p>}
      {rules.length > 0 && (
        <ul className="grid gap-2">
          {rules.map(({ id, label, detail }) => (
            <li key={id} className="text-xs">
              {id.startsWith("automation.") ? (
                <Button onClick={() => go({ page: "organize", type: "automations", id })}>{label}</Button>
              ) : (
                <strong>{label}</strong>
              )}
              <p className="text-muted">{detail}</p>
            </li>
          ))}
        </ul>
      )}
      {run && !blocked && coverage !== "unchecked" && links.contact && links.strip && (
        <NightRouteDraftPanel
          key={coverage}
          status={planStatus}
          expiresAt={expiresAt}
          coverage={coverage}
          links={links}
          entityName={(id) => (Object.hasOwn(h.entities, id) ? h.entities[id].name : id)}
        />
      )}
      {run && (
        <div className="grid gap-2">
          <p className="text-xs text-muted">
            Simulated thresholds are 20 seconds and below 20 lx. The already-open door case uses destination motion without a recent contact event. The test
            only considers turning on the selected strip.
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            {Object.values(nightRouteCases).map(({ label, input }) => {
              const { result, reason } = evaluateNightRoute(planStatus, linked, coverage, input);
              return (
                <div key={label} className="rounded-md border border-line px-2.5 py-2 text-xs">
                  <h3 className="font-semibold">{label}</h3>
                  <p className="mt-1">{result}</p>
                  <p className="mt-1 text-muted">{reason}</p>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
