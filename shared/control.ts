// What a control may ask for, and the Home Assistant calls that does it
// (docs/design/control-panel.md, "The rule about services"). Pure: the server
// decides with it, the page offers controls with it. The page sends an intent,
// never a service name. socket.ts checks every call again (CONTROL_SERVICES).

export const CONTROL_INTENTS = [
  "on",
  "off",
  "brightness",
  "kelvin",
  "percentage",
  "open",
  "close",
  "stop",
  "position",
  "temperature",
  "mode",
  "play_pause",
  "next",
  "previous",
  "volume",
  "lock",
  "unlock",
  "start",
  "pause",
  "dock",
  "run",
  "press",
] as const;
export type ControlIntent = (typeof CONTROL_INTENTS)[number];
export type ControlRequest = { intent: ControlIntent; entityIds: string[]; value?: number | string; confirmed?: true };
export type ControlResponse = { ok: true } | { ok: false; error: string; needsConfirm?: true };

export type ControlEntity = { domain: string; deviceClass: string | null; disabled: boolean; attributes: Record<string, unknown> };
export type ControlCall = { domain: string; service: string; entityIds: string[]; data?: Record<string, unknown> };
export type ControlPlan = { ok: true; calls: ControlCall[] } | { ok: false; error: string };

const PER_CALL = 100;

// "domain" -> intent -> service, and the supported_features bits it needs (0: every entity of the domain can).
type Rule = readonly [service: string, features: number];
const ON_OFF = { on: ["turn_on", 0], off: ["turn_off", 0] } as const;
const RULES: Readonly<Record<string, Partial<Record<ControlIntent, Rule>>>> = {
  light: { ...ON_OFF, brightness: ["turn_on", 0], kelvin: ["turn_on", 0] },
  switch: ON_OFF,
  input_boolean: ON_OFF,
  humidifier: ON_OFF,
  automation: ON_OFF,
  fan: { on: ["turn_on", 32], off: ["turn_off", 16], percentage: ["set_percentage", 1] },
  cover: { open: ["open_cover", 1], close: ["close_cover", 2], position: ["set_cover_position", 4], stop: ["stop_cover", 8] },
  climate: { temperature: ["set_temperature", 1], mode: ["set_hvac_mode", 0] },
  media_player: {
    on: ["turn_on", 128],
    off: ["turn_off", 256],
    play_pause: ["media_play_pause", 1 | 16384],
    next: ["media_next_track", 32],
    previous: ["media_previous_track", 16],
    volume: ["volume_set", 4],
  },
  lock: { lock: ["lock", 0], unlock: ["unlock", 0] },
  valve: { open: ["open_valve", 1], close: ["close_valve", 2] },
  vacuum: { start: ["start", 8192], pause: ["pause", 4], dock: ["return_to_base", 16] },
  scene: { run: ["turn_on", 0] },
  script: { run: ["turn_on", 0] },
  input_button: { press: ["press", 0] },
};

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** What this entity can do, so the page offers only that. */
export function intentsFor(entity: { domain: string; supportedFeatures?: unknown; attributes: Record<string, unknown> }): ControlIntent[] {
  const { domain, attributes } = entity;
  const features = typeof entity.supportedFeatures === "number" ? entity.supportedFeatures : 0;
  if (!Object.hasOwn(RULES, domain)) return [];
  return (Object.entries(RULES[domain]) as [ControlIntent, Rule][])
    .filter(([intent, [, needs]]) => {
      if ((features & needs) !== needs) return false;
      if (domain === "light" && intent === "brightness") return strings(attributes.supported_color_modes).some((m) => m !== "onoff" && m !== "unknown");
      if (domain === "light" && intent === "kelvin") return strings(attributes.supported_color_modes).includes("color_temp");
      if (intent === "mode") return strings(attributes.hvac_modes).length > 0;
      return true;
    })
    .map(([intent]) => intent);
}

export const GUARDED_COVERS: ReadonlySet<string> = new Set(["garage", "gate", "door"]);

/** Whether the person must say yes first. `value` is the position asked for: 0 closes. */
export function needsConfirm(intent: ControlIntent, entity: { domain: string; deviceClass: string | null }, value?: number | string): boolean {
  if (intent === "unlock") return true;
  if (intent === "open" && entity.domain === "valve") return true;
  const opens = intent === "open" || (intent === "position" && value !== 0);
  return opens && entity.domain === "cover" && GUARDED_COVERS.has(entity.deviceClass ?? "");
}

const whole = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const limit = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

type Data = { ok: true; data?: Record<string, unknown> } | { ok: false; error: string };

// The service data for an intent: the same for every entity, or a refusal.
function dataFor(intent: ControlIntent, value: number | string | undefined, entities: ControlEntity[]): Data {
  const no = (error: string): Data => ({ ok: false, error });
  const send = (data: Record<string, unknown>): Data => ({ ok: true, data });
  switch (intent) {
    case "brightness":
      return whole(value, 1, 100) ? send({ brightness_pct: value }) : no("Brightness goes from 1 to 100.");
    case "kelvin": {
      if (!whole(value, 1000, 10000)) return no("That isn't a colour temperature.");
      // Each light's own range. One value must suit all of them.
      const clamped = new Set(
        entities.map((e) => Math.min(Math.max(value, limit(e.attributes.min_color_temp_kelvin, 1000)), limit(e.attributes.max_color_temp_kelvin, 10000))),
      );
      return clamped.size === 1
        ? send({ color_temp_kelvin: [...clamped][0] })
        : no("These lights can't all show that colour temperature. Set them one by one.");
    }
    case "percentage":
      return whole(value, 0, 100) ? send({ percentage: value }) : no("Speed goes from 0 to 100.");
    case "position":
      return whole(value, 0, 100) ? send({ position: value }) : no("Position goes from 0 to 100.");
    case "temperature": {
      if (typeof value !== "number" || !Number.isFinite(value) || value < -50 || value > 150) return no("That isn't a temperature.");
      const fits = entities.every((e) => value >= limit(e.attributes.min_temp, -50) && value <= limit(e.attributes.max_temp, 150));
      return fits ? send({ temperature: value }) : no("That temperature is outside what the thermostat allows.");
    }
    case "mode":
      return typeof value === "string" && entities.every((e) => strings(e.attributes.hvac_modes).includes(value))
        ? send({ hvac_mode: value })
        : no("The thermostat doesn't offer that mode.");
    case "volume":
      return typeof value === "number" && value >= 0 && value <= 100 ? send({ volume_level: value / 100 }) : no("Volume goes from 0 to 100.");
    default:
      return value === undefined ? { ok: true } : no("That control takes no value.");
  }
}

/** What to call for a request, or why not. */
export function controlCalls(request: ControlRequest, entities: Readonly<Record<string, ControlEntity | undefined>>): ControlPlan {
  const { intent, entityIds, value } = request;
  const no = (error: string): ControlPlan => ({ ok: false, error });
  const found: ControlEntity[] = [];
  const byService = new Map<string, { domain: string; service: string; ids: string[] }>();
  for (const id of entityIds) {
    const entity = Object.hasOwn(entities, id) ? entities[id] : undefined;
    if (!entity) return no("Taxis can't find one of those devices. Reload the page.");
    if (entity.disabled) return no("One of those devices is disabled in Home Assistant.");
    const { domain, attributes } = entity;
    if (!intentsFor({ domain, supportedFeatures: attributes.supported_features, attributes }).includes(intent))
      return no("One of those devices can't do that.");
    found.push(entity);
    const [service] = RULES[domain][intent]!;
    const name = `${domain}.${service}`;
    if (!byService.has(name)) byService.set(name, { domain, service, ids: [] });
    byService.get(name)!.ids.push(id);
  }
  if (found.length === 0) return no("Nothing was chosen.");
  const made = dataFor(intent, value, found);
  if (!made.ok) return made;

  const calls: ControlCall[] = [];
  for (const { domain, service, ids } of byService.values()) {
    const data = domain === "automation" && service === "turn_off" ? { stop_actions: true } : made.data;
    for (let i = 0; i < ids.length; i += PER_CALL) calls.push({ domain, service, entityIds: ids.slice(i, i + PER_CALL), ...(data ? { data } : {}) });
  }
  return { ok: true, calls };
}
