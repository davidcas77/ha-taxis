import { CAPABILITY_LABEL, type AreaInventory } from "../inventory.ts";
import { type EntityItem } from "../types.ts";
import { type Severity, type HealthItem, type HealthFinding, SOURCE_UNAVAILABLE_HOURS } from "./types.ts";
import { HOUR, itemKey, itemName, bump, timeOf, ageText, names, type Ctx, inventoryOf } from "./context.ts";

// ---------------------------------------------------------------------------
// 2: entities that have not reported for a long time.
// ---------------------------------------------------------------------------

// Entities whose state is often unknown without anything being wrong.
export const QUIET_DOMAINS = new Set(["button", "input_button", "event", "scene", "tts", "stt", "notify", "wake_word", "conversation", "ai_task"]);

type Out = { entity: EntityItem; since: number; ms: number };

export function unavailableChecks(c: Ctx): HealthFinding[] {
  const threshold = c.opts.unavailableHours * HOUR;
  const groups = new Map<string, { label: string; areaId: string | null; out: Out[] }>();
  for (const e of Object.values(c.h.entities)) {
    if (e.disabled || QUIET_DOMAINS.has(e.domain)) continue;
    const state = c.stateOf(e.entityId);
    if (state !== "unavailable" && state !== "unknown") continue;
    const since = timeOf(c.states[e.entityId]?.lastChanged);
    if (since === null || c.now - since < threshold) continue;
    const device = e.deviceId ? c.h.devices[e.deviceId] : undefined;
    if (device?.disabled) continue;
    const key = device ? `device:${device.id}` : `entity:${e.entityId}`;
    const g = groups.get(key) ?? { label: device ? device.name : e.name, areaId: device?.areaId ?? e.areaId, out: [] };
    g.out.push({ entity: e, since, ms: c.now - since });
    groups.set(key, g);
  }

  const out: HealthFinding[] = [];
  for (const [key, g] of groups) {
    g.out.sort((a, b) => a.entity.name.localeCompare(b.entity.name) || a.entity.entityId.localeCompare(b.entity.entityId));
    const ids = g.out.map((o) => o.entity.entityId);
    const gone = g.out.some((o) => c.stateOf(o.entity.entityId) === "unavailable");
    // Used by something that runs: one level up.
    const users = usersOf(c, ids);
    const dashboards = new Set<string>();
    for (const id of ids) for (const i of c.usedBy.get(id) ?? []) if (i.kind === "dashboard") dashboards.add(itemName(i));
    const base: Severity = gone ? "warning" : "info";
    const severity = users.length > 0 ? bump(base) : base;
    const shortest = Math.min(...g.out.map((o) => o.ms));

    const lines = g.out.map((o) => {
      const counted = countedAs(c, o.entity);
      return `${o.entity.name} (${o.entity.entityId}) has been ${c.stateOf(o.entity.entityId)} for ${ageText(o.ms)}${c.states[o.entity.entityId]?.restored ? ", and its integration no longer provides it" : ""}${counted ? `; counts as ${counted}` : ""}`;
    });
    const usedLine = users.length > 0 ? ` Used by ${names(users)}.` : "";
    const dashLine = dashboards.size > 0 ? ` On ${names([...dashboards].sort())}.` : "";
    out.push({
      id: `unavailable:${key}`,
      check: "unavailable",
      severity,
      area: g.areaId ?? undefined,
      entity: ids[0],
      entities: ids,
      title: `${g.label} has not reported for ${ageText(shortest)}`,
      detail: `${lines.join(". ")}.${usedLine}${dashLine}`,
    });
  }
  return [...out, ...hubChecks(c)];
}

// The automations, scripts and scenes that use any of these entities, by name.
function usersOf(c: Ctx, ids: string[]): string[] {
  const users = new Map<string, HealthItem>();
  for (const id of ids) for (const i of c.usedBy.get(id) ?? []) if (i.kind !== "dashboard") users.set(itemKey(i), i);
  return [...users.values()].map(itemName).sort();
}

// One summary per hub when most devices that connect through it are unavailable,
// on top of the findings per device.
function hubChecks(c: Ctx): HealthFinding[] {
  const hubs = new Map<string, { total: number; down: { name: string; ids: string[]; ms: number }[] }>();
  for (const d of Object.values(c.h.devices)) {
    const hub = d.viaDeviceId ? c.h.devices[d.viaDeviceId] : undefined;
    if (d.disabled || !hub || hub.disabled) continue;
    const counted = d.entityIds.filter((id) => {
      const e = c.h.entities[id];
      return e && !e.disabled && !QUIET_DOMAINS.has(e.domain);
    });
    if (counted.length === 0) continue;
    const g = hubs.get(hub.id) ?? { total: 0, down: [] };
    const ids = counted.filter((id) => c.stateOf(id) === "unavailable");
    const ages = ids.flatMap((id) => {
      const since = timeOf(c.states[id]?.lastChanged);
      return since === null ? [] : [c.now - since];
    });
    const looksDown = ids.length * 2 >= counted.length;
    // We can't tell how long it has been down, so it doesn't count either way.
    if (looksDown && ages.length === 0) continue;
    hubs.set(hub.id, g);
    g.total++;
    const ms = Math.min(...ages);
    if (looksDown && ms >= SOURCE_UNAVAILABLE_HOURS * HOUR) g.down.push({ name: d.name, ids, ms });
  }

  const out: HealthFinding[] = [];
  for (const [hubId, { total, down }] of hubs) {
    // At least 3 devices, and at least 80% of them.
    if (down.length < 3 || down.length * 5 < total * 4) continue;
    const hub = c.h.devices[hubId];
    const ids = down.flatMap((d) => d.ids).sort();
    const users = usersOf(c, ids);
    const usedLine = users.length > 0 ? ` Used by ${names(users)}.` : "";
    const reporting = hub.entityIds.some((id) => {
      const e = c.h.entities[id];
      const state = c.stateOf(id);
      return e && !e.disabled && !QUIET_DOMAINS.has(e.domain) && state !== undefined && state !== "unavailable" && state !== "unknown";
    });
    const cause = reporting
      ? `${hub.name} itself is still reporting, so a shared cause is more likely between the hub and its devices (their radio network, or the app that runs it) than the hub's own power or network. Check that first.`
      : "A shared cause (the hub, its power, its network connection, or the app that runs it) is more likely than each device failing, so check that first.";
    out.push({
      id: `unavailable:hub:${hubId}`,
      check: "unavailable",
      severity: users.length > 0 ? "error" : "warning",
      area: hub.areaId ?? undefined,
      entity: ids[0],
      entities: ids,
      title: `${hub.name}: ${down.length} of ${total} devices behind it are not reporting`,
      detail: `${down.length} of the ${total} devices that connect through ${hub.name} have each been unavailable for about ${ageText(Math.min(...down.map((d) => d.ms)))}. ${cause} Devices: ${names(down.map((d) => d.name).sort())}.${usedLine}`,
    });
  }
  return out;
}

// "a Motion sensor in the Hallway", for an entity an area counts.
function countedAs(c: Ctx, e: EntityItem): string | null {
  if (!e.areaId) return null;
  const inv = inventoryOf(c, e.areaId);
  for (const cap of Object.keys(inv) as (keyof AreaInventory)[]) {
    if (inv[cap].some((r) => r.entityId === e.entityId && r.counts))
      return `${CAPABILITY_LABEL[cap].toLowerCase()} in ${c.h.areas[e.areaId]?.name ?? e.areaId}`;
  }
  return null;
}
