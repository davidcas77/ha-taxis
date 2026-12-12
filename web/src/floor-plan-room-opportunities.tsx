import { useEffect, useMemo, useState } from "react";
import type { RoomLightControllersResponse } from "../../shared/health/lights.ts";
import type { AreaNode, Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import { lightingOverlapByChannel, planEntity, type RoomOpportunity } from "./floor-plan-opportunities.ts";
import { useHealth } from "./health.tsx";
import type { Route } from "./route.ts";
import { Button } from "./ui.tsx";

const PAGE_SIZE = 8;
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

export function RoomOpportunities({
  rooms,
  outside,
  selected,
  fetchedAt,
  current,
  unlocatedOpenings,
  unlocatedBindings,
  pick,
  go,
}: {
  rooms: readonly RoomOpportunity[];
  outside: readonly AreaNode[];
  selected: RoomOpportunity | undefined;
  fetchedAt: string;
  current: boolean;
  unlocatedOpenings: number;
  unlocatedBindings: number;
  pick: (room: RoomOpportunity) => void;
  go: (route: Route) => void;
}) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const { report, loading, error } = useHealth();
  const overlap = useMemo(() => (current && !error ? lightingOverlapByChannel(report, fetchedAt) : null), [current, error, report, fetchedAt]);

  return (
    <details open className="min-w-0 rounded-lg border border-line p-3">
      <summary className="cursor-pointer text-sm font-semibold">Automation opportunities · {count(rooms.length, "drawn room")}</summary>
      <p className="mt-2 text-xs text-muted">
        {overlap
          ? "Shows light conflicts found in the matching Health read. Check existing rules for each proposed route."
          : current && loading
            ? "Reading Home Assistant light conflicts…"
            : "Light conflicts could not be matched to this inventory. Check existing rules before drafting."}
      </p>
      {(unlocatedOpenings > 0 || unlocatedBindings > 0) && (
        <p className="mt-1 text-xs text-warn">
          Outside room geometry: {count(unlocatedOpenings, "opening")} and {count(unlocatedBindings, "entity binding")}.
        </p>
      )}
      {rooms.length > 0 && (
        <ul className="mt-2 divide-y divide-line border-y border-line">
          {rooms.slice(0, limit).map((item) => {
            const { floor, room, area, mappedLights, doors, windows, routes, strips, next } = item;
            const conflicts = new Set([...mappedLights].flatMap((id) => overlap?.get(id) ?? []));
            const check = conflicts.size ? [...conflicts].slice(0, 2).join(" · ") : next;
            return (
              <li key={JSON.stringify([floor.id, room.id])} className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1 py-2">
                <div className="min-w-0 flex-1 text-xs">
                  <p className="wrap-anywhere font-semibold text-fg">
                    {room.name} <span className="font-normal text-muted">· {floor.name}</span>
                  </p>
                  <p className="mt-0.5 text-muted">
                    {count(mappedLights.size, "mapped light channel")} · {count(doors, "drawn door")} · {count(windows, "drawn window")}
                  </p>
                  {area && (doors > 0 || strips.length > 0) && (
                    <p className="text-muted">
                      Night route: {count(routes.length, "linked door candidate")} · {count(strips.length, "strip option")}
                    </p>
                  )}
                  <p className={conflicts.size ? "wrap-anywhere text-warn" : "wrap-anywhere text-fg"}>{check}</p>
                </div>
                <Button aria-pressed={selected === item} aria-label={`Review ${room.name} on ${floor.name}`} onClick={() => pick(item)}>
                  {current && routes.length > 0 && strips.length > 0 ? "Review route" : "Review room"}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {rooms.length > limit && (
        <Button className="mt-2" onClick={() => setLimit((value) => value + PAGE_SIZE)}>
          Show more rooms ({rooms.length - limit})
        </Button>
      )}
      {outside.length > 0 && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer font-medium">{count(outside.length, "Home Assistant area")} outside the drawing</summary>
          <p className="my-2 text-muted">These areas have no explicit room link in this drawing. Open one to review its equipment and rules.</p>
          <ul className="flex max-h-40 flex-wrap gap-2 overflow-auto">
            {outside.map(({ id, name }) => (
              <li key={id}>
                <Button onClick={() => go({ page: "guide", areaId: id })}>{name}</Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </details>
  );
}

export function SelectedRoomOpportunities({ h, item, readRules, go }: { h: Hierarchy; item: RoomOpportunity; readRules: boolean; go: (route: Route) => void }) {
  const [coverage, setCoverage] = useState<{ key: string; result: RoomLightControllersResponse } | null>(null);
  const areaId = item.area?.id;
  const key = readRules && areaId && item.mappedLights.size ? JSON.stringify([areaId, h.fetchedAt]) : null;
  useEffect(() => {
    if (!key || !areaId) return;
    let active = true;
    void api.roomLightControllers(areaId).then((result) => {
      if (active) setCoverage({ key, result });
    });
    return () => {
      active = false;
    };
  }, [key, areaId]);
  const result = coverage?.key === key ? coverage.result : null;
  const controllers = result?.ok
    ? result.controllers.flatMap((controller) => {
        const lights = controller.lights.filter((id) => item.mappedLights.has(id));
        return lights.length ? [{ ...controller, lights }] : [];
      })
    : [];

  return (
    <div className="grid gap-1.5 border-t border-line pt-2 text-xs" aria-label="Room automation evidence">
      <p className="font-medium">{item.next}</p>
      {item.findings.length > 0 && (
        <ul className="list-disc space-y-1 pl-4 text-muted">
          {item.findings.map((finding) => (
            <li key={finding}>{finding}</li>
          ))}
        </ul>
      )}
      {key && (
        <div>
          <p className="font-medium">
            {controllers.length ? "Existing controls on mapped lights" : result ? "Controller coverage needs review" : "Reading existing light controls…"}
          </p>
          {controllers.length > 0 && (
            <ul className="mt-1 grid gap-1">
              {controllers.map(({ id, entityId, name, lights }) => (
                <li key={id} className="min-w-0">
                  {entityId ? <Button onClick={() => go({ page: "organize", type: "automations", id: entityId })}>{name}</Button> : <strong>{name}</strong>}{" "}
                  <span className="wrap-anywhere text-muted">{lights.map((id) => planEntity(h, id)?.name ?? id).join(", ")}</span>
                </li>
              ))}
            </ul>
          )}
          {result && (
            <p className="mt-1 text-muted">
              {result.ok && result.unreadable > 0 ? `${count(result.unreadable, "configuration")} could not be read. ` : ""}
              Check the exact route for other rules, buttons and external controls.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
