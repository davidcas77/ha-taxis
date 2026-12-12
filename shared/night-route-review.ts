import { ENTITY_ID_RE } from "./changes.ts";
import type { EntityItem, Hierarchy } from "./types.ts";

export const NIGHT_ROUTE_REPORT_SECONDS = 300;
export const NIGHT_ROUTE_REVIEW_MS = 60_000;
export const NIGHT_ROUTE_SUN = "sun.sun";

export const nightRouteFields = {
  contact: { label: "Entry door contact", domains: ["binary_sensor"] },
  strip: { label: "Destination strip", domains: ["light"] },
  motion: { label: "Destination motion", domains: ["binary_sensor"] },
  illuminance: { label: "Destination illuminance", domains: ["sensor"] },
  main: { label: "Main light or its switch", domains: ["light", "switch"] },
  pause: { label: "Pause helper", domains: ["input_boolean"] },
} as const;

export type NightRouteField = keyof typeof nightRouteFields;
export type NightRouteEntities = Record<NightRouteField, string>;
export type NightRouteReviewRequest = NightRouteEntities & { from: string; to: string };
export type NightRouteController = {
  id: string;
  entityId: string | null;
  name: string;
  state: "on" | "off" | "unknown";
  kind: "automation" | "script" | "scene";
};
export type NightRouteReviewResponse =
  { ok: true; controllers: NightRouteController[]; opaque: NightRouteController[]; truncated: boolean; issues: string[] } | { ok: false; error: string };

export function validNightRouteId(field: NightRouteField, id: string) {
  return id.length <= (field === "strip" ? 220 : 255) && ENTITY_ID_RE.test(id) && nightRouteFields[field].domains.some((domain) => id.startsWith(`${domain}.`));
}

export const nightRouteAutomationId = (strip: string) => `taxis_night_route_${strip.slice("light.".length)}`;

const binary = (item: EntityItem) => item.state === "on" || item.state === "off";
const individual = (item: EntityItem) => !item.members.length && item.platform !== "group" && item.platform !== "template";
const active = (item: EntityItem | undefined): item is EntityItem => Boolean(item && item.inRegistry && !item.disabled && !item.restored && !item.maintenance);
const roles = { contact: "opening", strip: "light", motion: "motion", illuminance: "illuminance" } as const;

export function nightRouteSignalLink(h: Hierarchy, request: NightRouteReviewRequest, field: NightRouteField) {
  const { from, to } = request;
  const { label } = nightRouteFields[field];
  const id = request[field];
  const item = Object.hasOwn(h.entities, id) ? h.entities[id] : undefined;
  const issues: string[] = [];
  if (!validNightRouteId(field, id) || !active(item) || !individual(item))
    return { item: null, issues: [`${label} needs an active, individual Home Assistant entity.`] };
  if (field !== "contact" && field !== "pause" && item.areaId !== to) issues.push(`${label} belongs to a different Home Assistant room.`);
  if (item.deviceId && h.devices[item.deviceId]?.disabled) issues.push(`${label} belongs to a disabled device.`);
  if (field === "contact" && item.areaId !== null && item.areaId !== from && item.areaId !== to)
    issues.push("The door contact is assigned to a different Home Assistant room.");
  if (field === "pause" && item.areaId !== null && item.areaId !== to) issues.push("The pause helper belongs to a different Home Assistant room.");
  if (field in roles && item.role !== roles[field as keyof typeof roles]) issues.push(`${label} has an unexpected device class.`);
  if (field === "pause" && item.platform !== "input_boolean") issues.push("The pause control needs a native input_boolean helper.");
  return { item, issues };
}

export function nightRouteSignalIssues(h: Hierarchy, request: NightRouteReviewRequest, now: number): string[] {
  const issues: string[] = [];
  const { from, to } = request;
  if (from === to || !Object.hasOwn(h.areas, from) || !Object.hasOwn(h.areas, to)) issues.push("Two distinct Home Assistant room links are required.");
  const entity = (id: string) => (Object.hasOwn(h.entities, id) ? h.entities[id] : undefined);
  const sun = entity(NIGHT_ROUTE_SUN);
  if (!sun || sun.restored || sun.disabled || (sun.state !== "above_horizon" && sun.state !== "below_horizon"))
    issues.push("Home Assistant’s sun.sun needs a known horizon state.");
  for (const [field, { label }] of Object.entries(nightRouteFields) as [NightRouteField, (typeof nightRouteFields)[NightRouteField]][]) {
    const { item, issues: linkIssues } = nightRouteSignalLink(h, request, field);
    issues.push(...linkIssues);
    if (!item) continue;
    if (field === "illuminance") {
      const lux = item.state?.trim() ? Number(item.state) : NaN;
      if (item.unit !== "lx" || !Number.isFinite(lux) || lux < 0) issues.push("Illuminance needs a valid reading in lx.");
      const timestamp = Date.parse(item.lastReported ?? "");
      if (!Number.isFinite(timestamp) || now < timestamp || now - timestamp > NIGHT_ROUTE_REPORT_SECONDS * 1000)
        issues.push("The illuminance entity needs a report from the last 5 minutes.");
    } else if (!binary(item)) {
      issues.push(`${label} needs a known on or off state.`);
    }
    if ((field === "motion" || field === "contact") && !Number.isFinite(Date.parse(item.lastChanged ?? "")))
      issues.push(`${label} is missing a Home Assistant state timestamp.`);
  }
  return issues;
}
