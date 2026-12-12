import { entityIdsIn, serviceCalls } from "../health-scan.ts";
import {
  nightRouteAutomationId,
  nightRouteSignalIssues,
  type NightRouteController,
  type NightRouteReviewRequest,
  type NightRouteReviewResponse,
} from "../night-route-review.ts";
import { type HealthItem, type HealthFinding, type HealthInput } from "./types.ts";
import {
  isObject,
  itemKey,
  asItem,
  plural,
  names,
  type Ctx,
  isTaxisItem,
  enabled,
  areaOf,
  nameOf,
  reached,
  callCollector,
  context,
  inventoryOf,
} from "./context.ts";
import { automationIdFor } from "../recipes.ts";
import { canonicalId } from "../helpers.ts";

// ---------------------------------------------------------------------------
// 6: several automations switching the same lights.
// ---------------------------------------------------------------------------

const LIGHT_SERVICES = new Set(["light.turn_on", "light.turn_off", "light.toggle", "homeassistant.turn_on", "homeassistant.turn_off", "homeassistant.toggle"]);

// The lights a light entity stands for: itself, and the members if it is a group.
function lightsBehind(c: Ctx, id: string, seen = new Set<string>()): string[] {
  if (seen.has(id)) return [];
  seen.add(id);
  const e = c.h.entities[id];
  return [id, ...(e?.members ?? []).filter((m) => m.startsWith("light.")).flatMap((m) => lightsBehind(c, m, seen))];
}

function lightControllers(c: Ctx): Map<string, Set<string>> {
  const callsOf = callCollector(c);

  const controllers = new Map<string, Set<string>>();
  const automations = c.readable.filter((i) => i.kind === "automation" && enabled(c, i));
  for (const item of automations) {
    const key = itemKey(item);
    const lights = new Set<string>();
    if (isTaxisItem(item)) {
      // The recipes' automations take their lights as blueprint inputs.
      const input = isObject(item.config) && isObject(item.config.use_blueprint) ? item.config.use_blueprint.input : undefined;
      if (isObject(input)) {
        for (const k of ["light_target", "entry_lights", "main_lights", "accent_lights", "night_lights"]) {
          for (const id of entityIdsIn(input[k], c.domains)) if (id.startsWith("light.")) for (const l of lightsBehind(c, id)) lights.add(l);
        }
      }
    } else {
      for (const call of callsOf(item)) {
        if (!LIGHT_SERVICES.has(call.service)) continue;
        for (const id of reached(c, call, "light")) for (const l of lightsBehind(c, id)) lights.add(l);
      }
    }
    for (const l of lights) controllers.set(l, (controllers.get(l) ?? new Set<string>()).add(key));
  }
  return controllers;
}

export type RoomLightControllersResponse =
  { ok: true; controllers: { id: string; entityId: string | null; name: string; lights: string[] }[]; unreadable: number } | { ok: false; error: string };

export function roomLightControllers(input: HealthInput, areaId: string): RoomLightControllersResponse {
  const c = context(input);
  const code = c.codes[areaId]?.code;
  if (!code || !Object.hasOwn(c.h.areas, areaId)) return { ok: false, error: "This room is no longer available." };
  const inventory = inventoryOf(c, areaId);
  const group = canonicalId("light", code, c.suffix.lights);
  const targets = new Set([group, ...inventory.lights.filter((row) => row.counts).map((row) => row.entityId)].flatMap((id) => lightsBehind(c, id)));
  const own = `automation:${automationIdFor("motion_lights", code)}`;
  const byItem = new Map<string, string[]>();
  for (const [light, controllers] of lightControllers(c)) {
    if (!targets.has(light)) continue;
    for (const key of controllers) if (key !== own) byItem.set(key, [...(byItem.get(key) ?? []), light]);
  }
  return {
    ok: true,
    controllers: c.readable
      .flatMap((item) => {
        const lights = byItem.get(itemKey(item));
        return lights ? [{ id: item.id, entityId: item.entityId, name: item.name, lights: lights.sort() }] : [];
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    unreadable: c.unreadable.filter((item) => item.kind === "automation" || item.kind === "script").length,
  };
}

const OPAQUE_LIGHT_SERVICES = /^(?:mqtt\.publish|rest_command\.|shell_command\.|python_script\.|remote\.)/;
const template = (value: string) => value.includes("{{") || value.includes("{%") || value.includes("!input");

// Review the actual channel, including disabled automations and the room’s own recipe.
// Keep this independent of the recipe inventory and of the Health warning thresholds.
export function reviewNightRoute(input: HealthInput, request: NightRouteReviewRequest): NightRouteReviewResponse {
  const c = context(input);
  const { strip } = request;
  const automationId = nightRouteAutomationId(strip);
  const controllers: NightRouteController[] = [];
  const opaque: NightRouteController[] = [];
  const reachesStrip = (id: string, seen = new Set<string>()): boolean => {
    if (id === strip) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return (c.h.entities[id]?.members ?? []).some((member) => reachesStrip(member, seen));
  };
  const unresolvedGroup = (id: string, seen = new Set<string>()): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    const item = c.h.entities[id];
    const members = item?.members ?? [];
    return (
      ((id.startsWith("group.") || item?.platform === "group") &&
        (!members.length || item?.restored || item?.state === "unknown" || item?.state === "unavailable")) ||
      members.some((member) => unresolvedGroup(member, seen))
    );
  };
  const devices = Object.values(c.h.devices);
  const areas = Object.values(c.h.areas);
  const deviceEntities = (id: string, seen = new Set<string>()): string[] => {
    if (seen.has(id)) return [];
    seen.add(id);
    return [...(c.h.devices[id]?.entityIds ?? []), ...devices.filter(({ viaDeviceId }) => viaDeviceId === id).flatMap(({ id }) => deviceEntities(id, seen))];
  };
  const extraTargets = (call: ReturnType<typeof serviceCalls>[number]) => [
    ...call.deviceIds.flatMap((id) => deviceEntities(id)),
    ...devices.filter(({ labels }) => labels.some((label) => call.labelIds.includes(label))).flatMap(({ id }) => deviceEntities(id)),
    ...areas.filter(({ labels }) => labels.some((label) => call.labelIds.includes(label))).flatMap(({ entityIds }) => entityIds),
  ];
  const scanActions = (value: unknown): { direct: boolean; uncertain: boolean } => {
    if (Array.isArray(value)) {
      const entries = value.map(scanActions);
      return { direct: entries.some(({ direct }) => direct), uncertain: entries.some(({ uncertain }) => uncertain) };
    }
    if (!isObject(value)) return { direct: false, uncertain: false };
    const entries = Object.values(value).map(scanActions);
    const device = value.domain === "light" && typeof value.device_id === "string" && typeof value.type === "string";
    const assigned = device && c.h.devices[value.device_id as string] ? deviceEntities(value.device_id as string) : undefined;
    return {
      direct: Boolean(assigned?.some((id) => reachesStrip(id))) || entries.some(({ direct }) => direct),
      uncertain:
        (device && !assigned) ||
        value.service_template !== undefined ||
        (value.data_template !== undefined && [...LIGHT_SERVICES].some((service) => value.action === service || value.service === service)) ||
        [value.action, value.service, value.perform_action, value.target].some((action) => typeof action === "string" && template(action)) ||
        entries.some(({ uncertain }) => uncertain),
    };
  };
  const row = (item: Pick<HealthItem, "id" | "entityId" | "name">, kind: NightRouteController["kind"]): NightRouteController => {
    const state = item.entityId ? c.stateOf(item.entityId) : undefined;
    return { id: item.id, entityId: item.entityId, name: item.name, state: state === "on" || state === "off" ? state : "unknown", kind };
  };

  const known = new Set<string>();
  for (const item of c.items) {
    if (item.kind === "dashboard") continue;
    if (item.entityId) known.add(item.entityId);
    const info = row(item, item.kind);
    const idTaken = item.kind === "automation" && (item.id === automationId || item.entityId === `automation.${automationId}`);
    if (!isObject(item.config)) {
      (idTaken ? controllers : opaque).push(info);
      continue;
    }
    const config = item.config;
    const blueprint = isObject(config.use_blueprint) ? config.use_blueprint : null;
    const actions = item.kind === "script" ? config.sequence : (config.actions ?? config.action);
    const { direct, uncertain } = scanActions(actions);
    const calls = serviceCalls(actions);
    const lighting = calls.filter(({ service }) => LIGHT_SERVICES.has(service));
    const targets = (call: (typeof calls)[number]) => [...call.entityIds, ...reached(c, call, "light"), ...reached(c, call, "group"), ...extraTargets(call)];
    const sceneTargets = item.kind === "scene" && isObject(config.entities) ? Object.keys(config.entities) : [];
    const writesStrip =
      idTaken ||
      direct ||
      lighting.some((call) => targets(call).some((id) => reachesStrip(id))) ||
      sceneTargets.some((id) => reachesStrip(id)) ||
      Boolean(blueprint && [...entityIdsIn(blueprint.input, c.domains)].some((id) => reachesStrip(id)));
    const unknownService = calls.some((call) => {
      const { service, dynamic, entityIds, areaIds, floorIds, labelIds, deviceIds } = call;
      if (OPAQUE_LIGHT_SERVICES.test(service) || service === "scene.apply" || service === "scene.create") return true;
      if (service.startsWith("script.") || service === "scene.turn_on" || service === "automation.trigger") {
        const ids = service.startsWith("script.") && service !== "script.turn_on" && service !== "script.toggle" ? [service] : entityIds;
        return dynamic || !ids.length || ids.some((id) => !c.byEntity.has(id));
      }
      return (
        LIGHT_SERVICES.has(service) &&
        (dynamic || ![entityIds, areaIds, floorIds, labelIds, deviceIds].some((ids) => ids.length) || targets(call).some((id) => unresolvedGroup(id)))
      );
    });
    if (writesStrip) controllers.push(info);
    else if (uncertain || unknownService || blueprint || sceneTargets.some((id) => unresolvedGroup(id))) opaque.push(info);
  }
  for (const item of Object.values(c.h.entities)) {
    const { domain, entityId, name } = item;
    if (known.has(entityId) || (domain !== "automation" && domain !== "script" && domain !== "scene")) continue;
    const info = row({ id: entityId, entityId, name }, domain);
    (entityId === `automation.${automationId}` ? controllers : opaque).push(info);
  }
  const sorted = (items: NightRouteController[]) => items.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)).slice(0, 30);
  const issues = nightRouteSignalIssues(c.h, request, input.now);
  const topologyFields = new Set(["new_entity_id", "area_id", "floor_id", "labels", "disabled_by"]);
  if (
    input.changes.some(
      (change) =>
        ["automation", "script", "helper"].includes(change.kind) ||
        Object.values(request).includes(change.targetId) ||
        Object.keys(change.after).some((field) => topologyFields.has(field)),
    )
  )
    issues.push("Pending Changes may affect this route or its controllers. Review them and check the route again.");
  return {
    ok: true,
    issues,
    truncated: controllers.length > 30 || opaque.length > 30,
    controllers: sorted(controllers),
    opaque: sorted(opaque),
  };
}

export function lightChecks(c: Ctx): HealthFinding[] {
  const controllers = lightControllers(c);

  // Lights with the same controllers are one finding.
  const groups = new Map<string, { controllers: string[]; lights: string[] }>();
  for (const [light, who] of controllers) {
    if (who.size < 2) continue;
    const list = [...who].sort();
    const g = groups.get(list.join("+")) ?? { controllers: list, lights: [] };
    g.lights.push(light);
    groups.set(list.join("+"), g);
  }

  const out: HealthFinding[] = [];
  for (const [key, g] of groups) {
    const lights = g.lights.sort((a, b) => nameOf(c, a).localeCompare(nameOf(c, b)) || a.localeCompare(b));
    // The group first: it names what the controllers have in common best.
    const lead = lights.find((id) => (c.h.entities[id]?.members.length ?? 0) > 0) ?? lights[0];
    const items = g.controllers.map((k) => c.readable.find((i) => itemKey(i) === k)!);
    const areas = new Set(lights.map((id) => areaOf(c, id) ?? ""));
    const label = (i: HealthItem) => `${i.name}${isTaxisItem(i) ? " (Taxis recipe)" : ""}`;
    out.push({
      id: `lights:${key}`,
      check: "lights",
      severity: "warning",
      area: areas.size === 1 && [...areas][0] ? [...areas][0] : undefined,
      entity: lead,
      entities: lights,
      item: asItem(items[0]),
      title: `${items.length} automations switch ${nameOf(c, lead)}${lights.length > 1 ? ` and ${plural(lights.length - 1, "other light")}` : ""}`,
      detail: `${names(items.map(label))} ${items.length === 2 ? "both" : "all"} turn the same lights on or off: ${names(lights.map((id) => nameOf(c, id)))}. They can undo each other. Scripts they call count. Keep one automation in charge of these lights, or make the others wait for it.`,
    });
  }
  return out;
}
