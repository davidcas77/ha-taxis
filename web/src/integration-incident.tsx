import type { AreaNode, EntityItem, Hierarchy } from "../../shared/types.ts";
import { isSensor, type IntegrationIncident } from "./integration-incidents.ts";
import type { Route } from "./state.tsx";

const count = (n: number, singular: string, plural: string) => `${n} ${n === 1 ? singular : plural}`;

function unavailableCount(entities: readonly EntityItem[]) {
  const sensors = entities.filter(isSensor).length;
  return sensors === entities.length
    ? `${count(sensors, "sensor", "sensors")} unavailable`
    : `${count(entities.length, "entity", "entities")} unavailable${sensors > 0 ? ` (${count(sensors, "sensor", "sensors")})` : ""}`;
}

function EntityEvidence({ entities, h }: { entities: readonly EntityItem[]; h: Hierarchy }) {
  return (
    <ul className="grid gap-1.5">
      {entities.map((entity) => (
        <li key={entity.entityId} className="grid gap-0.5 border-l border-line pl-2 wrap-anywhere">
          <span>
            <strong className="font-medium">{entity.name}</strong> · {h.areas[entity.areaId ?? ""]?.name ?? "Unassigned"} ·{" "}
            {entity.restored ? "Restored state" : entity.state === null ? "State missing" : entity.state === "unknown" ? "Unknown" : "Unavailable"}
          </span>
          <code className="text-muted">{entity.entityId}</code>
        </li>
      ))}
    </ul>
  );
}

export function RoomIncidents({
  incidents,
  h,
  room,
  go,
}: {
  incidents: readonly IntegrationIncident[];
  h: Hierarchy;
  room: AreaNode;
  go: (route: Route) => void;
}) {
  if (!incidents.length) return null;
  return (
    <section aria-label="Integration issues in this room" className="grid gap-2">
      {incidents.map((incident) => (
        <IntegrationIncidentCard key={incident.entry.id} incident={incident} h={h} room={room} go={go} />
      ))}
    </section>
  );
}

export function IntegrationIncidentCard({
  incident,
  h,
  room,
  go,
}: {
  incident: IntegrationIncident;
  h: Hierarchy;
  room?: AreaNode;
  go: (route: Route) => void;
}) {
  const { entry, status, unavailable, unverified, roomIds } = incident;
  const localUnavailable = room ? unavailable.filter(({ areaId }) => areaId === room.id) : unavailable;
  const localUnverified = room ? unverified.filter(({ areaId }) => areaId === room.id) : unverified;
  const unassigned = unavailable.filter(({ areaId }) => !areaId || !Object.hasOwn(h.areas, areaId)).length;
  const place = room ? " in this room" : roomIds.length ? `${unassigned > 0 ? " · " : " across "}${count(roomIds.length, "room", "rooms")}` : "";
  const ingress = typeof window !== "undefined" && window.location.pathname.startsWith("/api/hassio_ingress/");
  return (
    <article aria-label={entry.title} className="grid min-w-0 gap-1 rounded-lg border border-warn/30 bg-warn-soft p-3">
      <h3 className="text-sm font-semibold wrap-anywhere">{entry.title}</h3>
      <p className="text-xs">{status}</p>
      <p className="text-sm font-medium">
        {localUnavailable.length > 0
          ? `${unavailableCount(localUnavailable)}${place}`
          : localUnverified.length > 0
            ? `Availability unverified for ${count(localUnverified.length, "linked entity", "linked entities")}${room ? " in this room" : ""}`
            : "Impact on linked entities is unverified"}
        {!room && unassigned > 0 && ` · ${unassigned} unassigned`}
        {room && unavailable.length > localUnavailable.length && ` · ${unavailable.length} unavailable in total`}
      </p>
      <p className="text-xs">
        Inspect this entry in Home Assistant under Settings › Devices &amp; services. Then verify that linked readings return and check the rooms that use them.
      </p>
      <details className="mt-1 min-w-0 text-xs">
        <summary className="cursor-pointer rounded text-accent">Show integration evidence</summary>
        <div className="mt-2 grid gap-2">
          <p className="wrap-anywhere">
            Integration entry <code>{entry.id}</code> · {entry.domain} · <code>{entry.state}</code>
            {entry.reason && <> · {entry.reason}</>}
          </p>
          <p className="text-muted">
            Home Assistant inventory read <time dateTime={h.fetchedAt}>{new Date(h.fetchedAt).toLocaleString()}</time>. Entity links come from its registry.
          </p>
          {localUnavailable.length > 0 && <EntityEvidence entities={localUnavailable} h={h} />}
          {localUnverified.length > 0 && (
            <div className="grid gap-1">
              <p className="font-medium">Unverified availability ({localUnverified.length})</p>
              <EntityEvidence entities={localUnverified} h={h} />
            </div>
          )}
          {roomIds.length > 0 && (
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-muted">Rooms with unavailable entities</span>
              {roomIds.map((id) =>
                id === room?.id ? (
                  <span key={id}>{h.areas[id].name}</span>
                ) : (
                  <button
                    key={id}
                    type="button"
                    className="text-left font-medium text-accent hover:underline wrap-anywhere"
                    onClick={() => go({ page: "guide", areaId: id })}
                  >
                    {h.areas[id].name}
                  </button>
                ),
              )}
            </div>
          )}
          {ingress && (
            <a className="justify-self-start font-medium text-accent hover:underline" href="/config/integrations" target="_blank" rel="noreferrer">
              Open Home Assistant integrations
            </a>
          )}
        </div>
      </details>
    </article>
  );
}
