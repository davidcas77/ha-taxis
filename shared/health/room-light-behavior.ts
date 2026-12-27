import { motionLightsBlueprint } from "../blueprints/motion-lights.ts";
import { entityIdsIn, serviceCalls } from "../health-scan.ts";
import { isObject, isTaxisItem, reached, type Ctx } from "./context.ts";
import type { HealthItem } from "./types.ts";

export type LightRuleState = "enabled" | "disabled" | "unverified";
export type LightRuleTrigger = "motion" | "button" | "timer" | "other" | "unclear";
export type LightRuleEffect = "turn_on" | "turn_off" | "toggle" | "scene" | "possible";
export type RoomLightController = Pick<HealthItem, "id" | "entityId" | "name"> & {
  state: LightRuleState;
  triggers: LightRuleTrigger[];
  targets: { id: string; effects: LightRuleEffect[] }[];
};

const literalEntityId = /^[a-z_]+\.[a-z0-9_]+$/;
const list = (value: unknown) => (Array.isArray(value) ? value : value === undefined ? [] : [value]);
const ids = (value: unknown) => list(value).filter((entry): entry is string => typeof entry === "string" && literalEntityId.test(entry));
const field = (value: unknown, key: string) => (isObject(value) ? value[key] : undefined);
const availableStep = (value: unknown): value is Record<string, unknown> => isObject(value) && (value.enabled === undefined || value.enabled === true);
const isPress =
  /^(?:(?:remote_)?button_(?:short_|long_|double_|triple_)?(?:press|release)|(?:single|double|triple|long|short|initial)_press|short_release|long_release|pressed)$/;
const motionTypes = new Set(["motion", "no_motion", "occupied", "not_occupied", "presence", "no_presence"]);
const fixedTriggers = new Set([
  "calendar",
  "conversation",
  "geo_location",
  "homeassistant",
  "mqtt",
  "numeric_state",
  "sun",
  "tag",
  "time",
  "time_pattern",
  "zone",
]);

export function triggerKinds(c: Ctx, value: unknown): LightRuleTrigger[] {
  if (!isObject(value)) return ["unclear"];
  if (value.enabled === false) return [];
  if (!availableStep(value)) return ["unclear"];
  const platform = value.trigger ?? value.platform;
  if (platform === "state") {
    const sources = [...new Set(list(value.entity_id).flatMap((entry) => (typeof entry === "string" ? entry.split(",").map((id) => id.trim()) : [entry])))];
    if (!sources.length) return ["unclear"];
    return sources.map((id) => {
      const source = typeof id === "string" && literalEntityId.test(id) ? c.h.entities[id] : undefined;
      if (!source || source.disabled || source.restored) return "unclear";
      if (source.domain === "binary_sensor" && (source.role === "motion" || source.role === "presence") && value.attribute === undefined) {
        return "motion";
      }
      const eventGesture = list(value.to);
      if (
        (source.domain === "input_button" && value.attribute === undefined) ||
        (source.domain === "event" &&
          (value.attribute === undefined || value.attribute === "event_type") &&
          (["button", "doorbell"].includes(source.deviceClass ?? "") ||
            (value.attribute === "event_type" &&
              eventGesture.length > 0 &&
              eventGesture.every((gesture) => typeof gesture === "string" && isPress.test(gesture)))))
      )
        return "button";
      if (source.domain === "timer") return "timer";
      return source.domain === "event" || source.domain === "sensor" || source.domain === "input_boolean" ? "unclear" : "other";
    });
  }
  if (platform === "device") {
    if (typeof value.device_id !== "string" || !c.h.devices[value.device_id] || typeof value.type !== "string") return ["unclear"];
    if (value.domain === "binary_sensor" && motionTypes.has(value.type)) return ["motion"];
    if (typeof value.domain === "string" && isPress.test(value.type)) return ["button"];
    return ["unclear"];
  }
  if (platform === "event") {
    if (value.event_type === "timer.finished" || value.event_type === "timer.started") return ["timer"];
    const command = field(value.event_data, "command");
    if ((value.event_type === "zha_event" || value.event_type === "deconz_event") && typeof command === "string" && isPress.test(command)) return ["button"];
    return ["unclear"];
  }
  return [typeof platform === "string" && fixedTriggers.has(platform) ? "other" : "unclear"];
}

function ruleState(c: Ctx, id: string | null): LightRuleState {
  if (!id) return "unverified";
  const entity = c.h.entities[id];
  if (entity?.disabled) return "disabled";
  if (entity?.restored || c.states[id]?.restored) return "unverified";
  const state = c.stateOf(id);
  return state === "on" ? "enabled" : state === "off" ? "disabled" : "unverified";
}

export function* actionSteps(value: unknown): Generator<Record<string, unknown>> {
  for (const step of list(value).filter(availableStep)) {
    yield step;
    if (typeof step.stop === "string") break;
    if (Array.isArray(step.choose)) {
      for (const branch of step.choose.filter(availableStep)) yield* actionSteps(branch.sequence);
      yield* actionSteps(step.default);
    }
    if (step.if !== undefined) {
      yield* actionSteps(step.then);
      yield* actionSteps(step.else);
    }
    if (availableStep(step.repeat) && step.repeat.count !== 0) yield* actionSteps(step.repeat.sequence);
    yield* actionSteps(step.sequence);
    yield* actionSteps(step.parallel);
  }
}

const targetKeys = ["entity_id", "area_id", "floor_id", "label_id", "device_id"];
const targetFields = (value: unknown) => Object.fromEntries(targetKeys.map((key) => [key, field(value, key)]));
const effect = (value: unknown): LightRuleEffect | undefined => (value === "turn_on" || value === "turn_off" || value === "toggle" ? value : undefined);

function actionEvidence(c: Ctx, value: unknown, add: (ids: string[], effect: LightRuleEffect) => void, seen: Set<string>, depth = 0): void {
  for (const step of actionSteps(value)) {
    const action = step.action ?? step.service ?? step.perform_action ?? step.service_template;
    const [call] = serviceCalls({ action, ...targetFields(step), target: targetFields(step.target), data: targetFields(step.data) });
    if (!call) {
      // Templates can name any service. Only report an explicitly saved light target as a possible link.
      if (typeof action === "string" && /\{[{%]/.test(action)) {
        add([...ids(step.entity_id), ...ids(field(step.target, "entity_id")), ...ids(field(step.data, "entity_id"))], "possible");
      }
      const deviceEffect = effect(step.type);
      if (step.domain === "light" && deviceEffect && typeof step.device_id === "string") {
        const device = c.h.devices[step.device_id];
        const [id] = ids(step.entity_id);
        if (id && device?.entityIds.includes(id)) add([id], deviceEffect);
        else if (device)
          add(
            device.entityIds.filter((entity) => entity.startsWith("light.")),
            "possible",
          );
      }
      continue;
    }
    if (call.service.startsWith("light.") || /^homeassistant\.(turn_on|turn_off|toggle)$/.test(call.service)) {
      const lightingEffect = effect(call.service.split(".")[1]);
      // Other light services can alter a light even if their exact effect is not represented here.
      add(
        [...reached(c, call, "light"), ...call.entityIds.filter((id) => id.startsWith("group."))],
        call.dynamic || step.data_template ? "possible" : (lightingEffect ?? "possible"),
      );
    }
    if (call.dynamic) continue;
    if (call.service === "scene.turn_on") {
      for (const id of reached(c, call, "scene")) {
        const scene = c.byEntity.get(id);
        const entities = field(scene?.config, "entities");
        if (scene?.kind === "scene" && isObject(entities)) add(Object.keys(entities), "scene");
      }
    }
    if (!call.service.startsWith("script.") || depth >= 4) continue;
    const scripts = call.service === "script.turn_on" ? reached(c, call, "script") : [call.service];
    for (const id of scripts) {
      const script = c.byEntity.get(id);
      if (script?.kind !== "script" || seen.has(id) || c.h.entities[id]?.disabled) continue;
      seen.add(id);
      actionEvidence(c, field(script.config, "sequence"), add, seen, depth + 1);
      seen.delete(id);
    }
  }
}

function reachesLights(c: Ctx, id: string, seen = new Set<string>()): string[] {
  if (seen.has(id) || (!id.startsWith("light.") && !id.startsWith("group."))) return [];
  seen.add(id);
  const entity = c.h.entities[id];
  return [...(id.startsWith("light.") ? [id] : []), ...(entity && !entity.restored ? entity.members.flatMap((member) => reachesLights(c, member, seen)) : [])];
}

export function roomControllerEvidence(c: Ctx, item: HealthItem, roomLights: ReadonlySet<string>): RoomLightController | null {
  if (item.kind !== "automation" || !isObject(item.config)) return null;
  const { config, id, entityId, name } = item;
  const matched = new Map<string, Set<LightRuleEffect>>();
  const add = (targets: string[], effect: LightRuleEffect) => {
    for (const target of targets.flatMap((id) => reachesLights(c, id))) {
      if (!roomLights.has(target)) continue;
      const effects = matched.get(target) ?? new Set<LightRuleEffect>();
      effects.add(effect);
      matched.set(target, effects);
    }
  };
  const blueprint = config.use_blueprint;
  let triggers: LightRuleTrigger[];
  if (isObject(blueprint)) {
    const input = blueprint.input;
    const lightTarget = field(input, "light_target");
    const occupied = field(input, "occupied_entity");
    const sensor = typeof occupied === "string" && literalEntityId.test(occupied) ? c.h.entities[occupied] : undefined;
    if (
      isTaxisItem(item) &&
      blueprint.path === motionLightsBlueprint.path &&
      sensor?.domain === "binary_sensor" &&
      (sensor.role === "motion" || sensor.role === "presence") &&
      !sensor.disabled &&
      !sensor.restored &&
      ids(lightTarget).some((id) => id.startsWith("light.") && c.exists(id))
    ) {
      triggers = ["motion"];
      add(ids(lightTarget), "turn_off");
      const entries = ids(field(input, "entry_lights"));
      add(
        [...entries, ...(entries.length ? [] : ids(field(input, "main_lights"))), ...ids(field(input, "accent_lights")), ...ids(field(input, "night_lights"))],
        "turn_on",
      );
    } else {
      triggers = ["unclear"];
      add([...entityIdsIn(input, c.domains)], "possible");
    }
  } else {
    triggers = [...new Set(list(config.triggers ?? config.trigger).flatMap((value) => triggerKinds(c, value)))];
    actionEvidence(c, config.actions ?? config.action, add, new Set());
  }
  if (!matched.size) return null;
  const targets = [...matched.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, effects]) => ({ id, effects: [...effects].sort() }));
  return { id, entityId, name, state: ruleState(c, entityId), triggers, targets };
}
