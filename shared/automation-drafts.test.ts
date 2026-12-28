import { describe, expect, it } from "vitest";

import { rewrite } from "../server/references/rewrite.ts";
import {
  canonicalConfig,
  chosenCoverClass,
  DRAFT_ID_RE,
  DRAFT_SERVICES,
  draftConfig,
  draftContextError,
  draftShapeError,
  draftWords,
  installedDraft,
  isDraftId,
  type AutomationDraft,
  type DraftEntity,
  type DraftHouse,
} from "./automation-drafts.ts";

const ID = "taxis_draft_0123456789abcdef";

const act = (service: string, entityId: string, data: Record<string, number | string> = {}) => ({ type: "service" as const, service, entityId, data });
const draft = (over: Partial<AutomationDraft> = {}): AutomationDraft => ({
  version: 1,
  alias: "Study window",
  enabled: false,
  triggers: [{ type: "state", entityId: "binary_sensor.study_window", to: "on", forSeconds: 600 }],
  conditions: [],
  actions: [act("climate.turn_off", "climate.study")],
  expected: null,
  ...over,
});
const shape = (over: Record<string, unknown>) => draftShapeError({ ...draft(), ...over });

const entity = (name: string, over: Partial<DraftEntity> = {}): DraftEntity => ({
  name,
  deviceClass: null,
  members: [],
  maintenance: false,
  disabled: false,
  hidden: false,
  hvacModes: [],
  ...over,
});
// State class (what the list of entities shows), and the registry entry's two.
const cover = (name: string, state: string | null, chosen: string | null, original: string | null, over: Partial<DraftEntity> = {}) =>
  entity(name, { deviceClass: state, coverClasses: { chosen, original }, ...over });
const house: DraftHouse = {
  entities: {
    "binary_sensor.study_window": entity("Study window", { deviceClass: "window" }),
    "climate.study": entity("Study heating", { hvacModes: ["off", "heat"], supportedFeatures: 1, minTemp: 7, maxTemp: 30 }),
    "climate.range": entity("Range heating", { hvacModes: ["off", "heat_cool"], supportedFeatures: 2, minTemp: 7, maxTemp: 30 }),
    "cover.blind": cover("Study blind", "blind", null, "blind"),
    "cover.garage": cover("Garage", "garage", null, "garage"),
    "cover.relabelled": cover("Relabelled", "blind", "blind", "garage"),
    "cover.relabelled_back": cover("Relabelled back", "gate", "gate", "blind"),
    "cover.plain": cover("Plain cover", null, null, null),
    "cover.named": cover("Named blind", "blind", "blind", null),
    "cover.state_only": cover("State only", "blind", null, null),
    "cover.unread": entity("Unread", { deviceClass: "blind" }),
    "cover.all_blinds": cover("All blinds", "blind", null, "blind", { members: ["cover.blind"] }),
    "light.study": entity("Study light"),
    "light.study_group": entity("Study lights", { members: ["light.study"] }),
    "switch.pause": entity("Pause"),
    "switch.all": entity("All switches", { members: ["switch.pause"] }),
    "switch.hidden": entity("Hidden", { hidden: true }),
    "switch.disabled": entity("Disabled", { disabled: true }),
    "switch.config": entity("Config", { maintenance: true }),
    "fan.study": entity("Study fan"),
    "input_boolean.flag": entity("Flag"),
  },
  services: Object.keys(DRAFT_SERVICES),
  taxisIds: new Set(["switch.pause"]),
};
const context = (actions: AutomationDraft["actions"], over: Partial<AutomationDraft> = {}) => draftContextError(draft({ actions, ...over }), house);

describe("ids", () => {
  it("are taxis_draft_ and 16 lower-case hex characters", () => {
    expect(isDraftId(ID)).toBe(true);
    for (const id of ["taxis_draft_0123456789ABCDEF", `${ID}0`, "taxis_buttons_0123456789abcdef", null]) expect(isDraftId(id)).toBe(false);
    expect(DRAFT_ID_RE.test(ID)).toBe(true);
  });
});

describe("draftShapeError", () => {
  const every: AutomationDraft = draft({
    triggers: [
      { type: "state", entityId: "binary_sensor.a", to: "on" },
      { type: "numeric_state", entityId: "sensor.a", above: 1.5, below: 4, forSeconds: 86400 },
      { type: "time", at: "23:59" },
      { type: "sun", event: "sunset", offsetMinutes: -180 },
    ],
    conditions: [
      { type: "state", entityId: "input_boolean.flag", state: "on" },
      { type: "numeric_state", entityId: "sensor.a", below: 3 },
      { type: "time", after: "22:00", before: "06:00", weekdays: ["mon", "sun"] },
      { type: "dark" },
      { type: "light" },
    ],
    actions: [act("light.turn_on", "light.study", { brightness_pct: 40 }), { type: "delay", seconds: 3600 }, act("light.turn_off", "light.study")],
  });

  it("accepts every form", () => {
    expect(draftShapeError(every)).toBeNull();
    expect(draftShapeError({ ...every, enabled: true, expected: "a".repeat(64) })).toBeNull();
  });

  it("refuses a template string anywhere, the name included", () => {
    for (const text of ["{{ now() }}", "{% if x %}", "{# x #}"]) {
      expect(shape({ alias: text })).toMatch(/Templates/);
      expect(shape({ triggers: [{ type: "state", entityId: "binary_sensor.a", to: text }] })).toMatch(/Templates/);
      expect(shape({ conditions: [{ type: "state", entityId: "binary_sensor.a", state: text }] })).toMatch(/Templates/);
    }
  });

  it("refuses scenes, scripts, locks and everything else not in the table", () => {
    for (const [service, id] of [
      ["scene.turn_on", "scene.a"],
      ["script.turn_on", "script.a"],
      ["lock.unlock", "lock.a"],
      ["valve.open_valve", "valve.a"],
      ["siren.turn_on", "siren.a"],
      ["notify.notify", "notify.a"],
      ["automation.turn_off", "automation.a"],
      ["light.toggle", "light.a"],
      ["__proto__", "light.a"],
      ["constructor", "light.a"],
    ])
      expect(shape({ actions: [act(service, id)] }), service).toMatch(/can't run/);
    expect(shape({ actions: [act("light.turn_on", "switch.a")] })).toMatch(/can't act on/);
  });

  it("takes each service in the table, and no data belonging to another", () => {
    const ok: Record<string, Record<string, number | string>> = {
      "fan.set_percentage": { percentage: 100 },
      "climate.set_hvac_mode": { hvac_mode: "heat" },
      "climate.set_temperature": { temperature: 19.5 },
      "cover.set_cover_position": { position: 0 },
    };
    for (const service of Object.keys(DRAFT_SERVICES)) {
      const id = `${service.split(".")[0]}.a`;
      expect(shape({ actions: [act(service, id, ok[service])] }), service).toBeNull();
      const foreign = Object.hasOwn(DRAFT_SERVICES[service], "position") ? "percentage" : "position";
      expect(shape({ actions: [act(service, id, { ...ok[service], [foreign]: 1 })] }), service).toMatch(/doesn't take/);
      expect(shape({ actions: [act(service, id, { ...ok[service], entity_id: "lock.a" })] }), service).toMatch(/doesn't take/);
      if (ok[service]) expect(shape({ actions: [act(service, id)] }), service).toMatch(/needs/);
    }
  });

  it("refuses unknown keys at every level", () => {
    const extra = { extra: 1 };
    const inherited = JSON.parse('{"__proto__": 1}') as Record<string, unknown>;
    expect(shape(extra)).not.toBeNull();
    expect(shape({ mode: "parallel" })).not.toBeNull();
    for (const more of [extra, inherited]) {
      expect(shape({ triggers: [{ ...every.triggers[0], ...more }] })).not.toBeNull();
      expect(shape({ conditions: [{ type: "dark", ...more }] })).not.toBeNull();
      expect(shape({ actions: [{ ...act("light.turn_off", "light.a"), ...more }] })).not.toBeNull();
      expect(shape({ actions: [act("light.turn_off", "light.a", more as Record<string, number>)] })).not.toBeNull();
      expect(shape({ actions: [{ type: "delay", seconds: 1, ...more }, act("light.turn_off", "light.a")] })).not.toBeNull();
    }
  });

  it("keeps to the limits", () => {
    const off = act("light.turn_off", "light.a");
    const [t] = every.triggers;
    for (const over of [
      { version: 2 },
      { alias: "" },
      { alias: "a".repeat(81) },
      { alias: "a\nb" },
      { expected: "abc" },
      { enabled: "false" },
      { triggers: [] },
      { triggers: Array(6).fill(t) },
      { triggers: Array(1) },
      { conditions: Array(6).fill({ type: "dark" }) },
      { actions: [] },
      { actions: Array(11).fill(off) },
      { actions: [off, { type: "delay", seconds: 5 }] },
      { actions: [{ type: "delay", seconds: 3601 }, off] },
      { actions: [{ type: "delay", seconds: 1.5 }, off] },
      { triggers: [{ ...t, forSeconds: 86401 }] },
      { triggers: [{ ...t, forSeconds: Infinity }] },
      { triggers: [{ ...t, to: "unavailable" }] },
      { triggers: [{ ...t, to: "unknown" }] },
      { triggers: [{ type: "numeric_state", entityId: "sensor.a" }] },
      { triggers: [{ type: "numeric_state", entityId: "sensor.a", above: 5, below: 5 }] },
      { triggers: [{ type: "numeric_state", entityId: "sensor.a", above: NaN }] },
      { triggers: [{ type: "numeric_state", entityId: "sensor.a", above: "5" }] },
      { triggers: [{ type: "time", at: "24:00" }] },
      { triggers: [{ type: "sun", event: "noon" }] },
      { triggers: [{ type: "sun", event: "sunset", offsetMinutes: 181 }] },
      { triggers: [{ type: "sun", event: "sunset", offsetMinutes: 0.5 }] },
      { triggers: [{ type: "template", value_template: "x" }] },
      { conditions: [{ type: "time" }] },
      { conditions: [{ type: "time", weekdays: ["mon", "mon"] }] },
      { actions: [act("light.turn_on", "light.a", { brightness_pct: 0 })] },
      { actions: [act("light.turn_on", "light.a", { brightness_pct: 40.5 })] },
      { actions: [act("light.turn_on", "light.a", { color_temp_kelvin: 9001 })] },
      { actions: [act("light.turn_off", "light.a", { transition: 61 })] },
      { actions: [act("climate.set_hvac_mode", "climate.a", { hvac_mode: "boost" })] },
    ])
      expect(shape(over), JSON.stringify(over)).not.toBeNull();
  });

  it("does not send people, trackers, cameras, locks, alarms or automations", () => {
    for (const domain of ["person", "device_tracker", "camera", "lock", "alarm_control_panel", "automation", "sun"]) {
      expect(shape({ triggers: [{ type: "state", entityId: `${domain}.a`, to: "on" }] }), domain).toMatch(/can't look at/);
      expect(shape({ conditions: [{ type: "state", entityId: `${domain}.a`, state: "on" }] }), domain).toMatch(/can't look at/);
    }
  });

  it("never lets a new draft arrive switched on", () => {
    expect(shape({ enabled: true })).toMatch(/switched off/);
  });
});

describe("draftContextError", () => {
  it("accepts what the house can do", () => {
    expect(
      context([
        act("climate.turn_off", "climate.study"),
        act("climate.set_temperature", "climate.study", { temperature: 30 }),
        act("cover.open_cover", "cover.blind"),
        act("cover.close_cover", "cover.garage"),
        act("cover.stop_cover", "cover.all_blinds"),
        act("light.turn_off", "light.study_group"),
      ]),
    ).toBeNull();
  });

  it("refuses an invented, hidden, disabled or maintenance entity", () => {
    expect(context([act("light.turn_off", "light.invented")])).toMatch(/isn't in Home Assistant/);
    expect(context([act("light.turn_off", "light.study")], { triggers: [{ type: "state", entityId: "sensor.invented", to: "1" }] })).toMatch(/isn't/);
    expect(context([act("light.turn_off", "light.study")], { conditions: [{ type: "state", entityId: "sensor.invented", state: "1" }] })).toMatch(/isn't/);
    for (const id of ["switch.hidden", "switch.disabled", "switch.config"]) expect(context([act("switch.turn_off", id)]), id).toMatch(/disabled, hidden/);
  });

  it("refuses a service Home Assistant lacks", () => {
    expect(draftContextError(draft(), { ...house, services: [] })).toMatch(/no climate.turn_off/);
  });

  it("refuses to open a garage, a relabelled one, or a cover without a class", () => {
    for (const id of ["cover.garage", "cover.relabelled", "cover.relabelled_back", "cover.plain", "cover.state_only", "cover.unread"]) {
      expect(context([act("cover.open_cover", id)]), id).toMatch(/can only open/);
      expect(context([act("cover.set_cover_position", id, { position: 50 })]), id).toMatch(/can only open/);
    }
  });

  it("takes the user's choice for a cover its integration gives no class, and says so", () => {
    const actions = [act("cover.open_cover", "cover.named"), act("cover.set_cover_position", "cover.named", { position: 50 })];
    expect(context(actions)).toBeNull();
    const setAs = (id: string) => chosenCoverClass(house.entities[id]);
    expect(draftWords(draft({ actions }), (id) => house.entities[id].name, setAs).then).toEqual([
      "open Named blind (cover.named), which you set as a blind",
      "move Named blind (cover.named), which you set as a blind, to 50% open",
    ]);
    expect(setAs("cover.blind")).toBeNull();
  });

  it("refuses to open a cover group", () => {
    expect(context([act("cover.open_cover", "cover.all_blinds")])).toMatch(/group of covers/);
    expect(context([act("cover.set_cover_position", "cover.all_blinds", { position: 5 })])).toMatch(/group of covers/);
  });

  it("keeps a thermostat to its own modes and limits", () => {
    expect(context([act("climate.set_hvac_mode", "climate.study", { hvac_mode: "cool" })])).toMatch(/doesn't offer/);
    expect(context([act("climate.set_temperature", "climate.study", { temperature: 31 })])).toMatch(/outside/);
    expect(context([act("climate.set_temperature", "climate.study", { temperature: 6 })])).toMatch(/outside/);
    expect(context([act("climate.set_temperature", "climate.range", { temperature: 20 })])).toMatch(/single temperature/);
  });

  it("refuses a Taxis helper or pause switch, also inside a group", () => {
    expect(context([act("switch.turn_off", "switch.pause")])).toMatch(/Taxis's own/);
    expect(context([act("switch.turn_off", "switch.all")])).toMatch(/Taxis's own/);
  });

  it("refuses a draft that starts itself, groups expanded either way", () => {
    const on = (entityId: string) => ({ triggers: [{ type: "state" as const, entityId, to: "on" }] });
    for (const [trigger, target] of [
      ["light.study", "light.study"],
      ["light.study", "light.study_group"],
      ["light.study_group", "light.study"],
    ])
      expect(context([act("light.turn_on", target)], on(trigger)), `${trigger} ${target}`).toMatch(/start this same/);
    // Turning off through a group is no exception either.
    expect(context([act("light.turn_off", "light.study_group")], on("light.study"))).toMatch(/start this same/);
    expect(context([act("light.turn_off", "light.study_group")], on("light.study_group"))).toMatch(/start this same/);
  });

  it("allows turning off what triggers on on, or on what triggers on off", () => {
    const when = (entityId: string, to: string) => ({ triggers: [{ type: "state" as const, entityId, to }] });
    for (const id of ["light.study", "switch.other", "fan.study", "input_boolean.flag"]) {
      const domain = id.split(".")[0];
      const other: DraftHouse = { ...house, entities: { ...house.entities, "switch.other": entity("Other") } };
      const check = (service: string, to: string) => draftContextError(draft({ actions: [act(`${domain}.${service}`, id)], ...when(id, to) }), other);
      expect(check("turn_off", "on"), id).toBeNull();
      expect(check("turn_on", "off"), id).toBeNull();
      expect(check("turn_on", "on"), id).toMatch(/start this same/);
      expect(check("turn_off", "off"), id).toMatch(/start this same/);
    }
    // Each action is judged against each trigger.
    const again = [act("light.turn_off", "light.study"), { type: "delay" as const, seconds: 5 }, act("light.turn_on", "light.study")];
    expect(context(again, when("light.study", "on"))).toMatch(/start this same/);
    const both = [...when("light.study", "on").triggers, ...when("light.study", "off").triggers];
    expect(context([act("light.turn_off", "light.study")], { triggers: both })).toMatch(/start this same/);
    const number = [{ type: "numeric_state" as const, entityId: "light.study", above: 1 }];
    expect(context([act("light.turn_off", "light.study")], { triggers: number })).toMatch(/start this same/);
  });
});

describe("draftConfig", () => {
  it("is written by Taxis, off until it is switched on", () => {
    const d = draft({
      triggers: [
        { type: "state", entityId: "binary_sensor.study_window", to: "on", forSeconds: 600 },
        { type: "sun", event: "sunset", offsetMinutes: -90 },
        { type: "time", at: "07:30" },
      ],
      conditions: [{ type: "dark" }, { type: "time", after: "22:00", weekdays: ["mon"] }],
      actions: [{ type: "delay", seconds: 5 }, act("light.turn_on", "light.study", { brightness_pct: 40 })],
    });
    expect(draftConfig(ID, d)).toEqual({
      id: ID,
      alias: "Study window",
      description: expect.stringContaining("Taxis automation draft v1\n{"),
      initial_state: false,
      mode: "single",
      trigger: [
        { platform: "state", entity_id: "binary_sensor.study_window", to: "on", not_from: ["unavailable", "unknown"], for: { seconds: 600 } },
        { platform: "sun", event: "sunset", offset: "-01:30:00" },
        { platform: "time", at: "07:30:00" },
      ],
      condition: [
        { condition: "state", entity_id: "sun.sun", state: "below_horizon" },
        { condition: "time", after: "22:00:00", weekday: ["mon"] },
      ],
      action: [{ delay: { seconds: 5 } }, { service: "light.turn_on", target: { entity_id: "light.study" }, data: { brightness_pct: 40 } }],
    });
  });
});

describe("installedDraft", () => {
  const made = draft({
    conditions: [{ type: "state", entityId: "input_boolean.flag", state: "on" }],
    actions: [act("light.turn_on", "light.study", { brightness_pct: 40, transition: 2 })],
  });
  const stored = () => structuredClone(draftConfig(ID, made)) as Record<string, any>;
  const untouched = { kind: "untouched", draft: made };
  const reorder = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(reorder)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .reverse()
              .map(([k, x]) => [k, reorder(x)]),
          )
        : v;
  const renameKey = (o: Record<string, unknown>, from: string, to: string) => {
    o[to] = o[from];
    delete o[from];
  };

  it("knows its own config, on or off", () => {
    expect(installedDraft(ID, stored())).toEqual(untouched);
    const on = { ...made, enabled: true };
    expect(installedDraft(ID, draftConfig(ID, on))).toEqual({ kind: "untouched", draft: on });
  });

  it("does not mind the order of keys", () => {
    expect(installedDraft(ID, reorder(stored()))).toEqual(untouched);
  });

  it("does not mind either spelling", () => {
    const changes: ((c: Record<string, any>) => void)[] = [
      (c) => renameKey(c, "trigger", "triggers"),
      (c) => renameKey(c, "condition", "conditions"),
      (c) => renameKey(c, "action", "actions"),
      (c) => c.trigger.forEach((t: Record<string, unknown>) => renameKey(t, "platform", "trigger")),
      (c) => c.action.forEach((a: Record<string, unknown>) => renameKey(a, "service", "action")),
    ];
    for (const change of changes) {
      const config = stored();
      change(config);
      expect(installedDraft(ID, config), String(change)).toEqual(untouched);
    }
    const all = stored();
    for (const change of changes.slice().reverse()) change(all);
    expect(installedDraft(ID, all)).toEqual(untouched);
    expect(canonicalConfig(all)).toEqual(canonicalConfig(stored()));
  });

  it("sees a real difference", () => {
    const changes: ((c: Record<string, any>) => void)[] = [
      (c) => (c.action[0].data.brightness_pct = 41),
      (c) => (c.action[0].target.entity_id = "light.study_group"),
      (c) => (c.action[0].service = "light.turn_off"),
      (c) => c.action.push({ service: "lock.unlock", target: { entity_id: "lock.front" } }),
      (c) => (c.actions = [{ service: "lock.unlock" }]),
      (c) => delete c.trigger[0].not_from,
      (c) => (c.condition = []),
      (c) => (c.mode = "parallel"),
      (c) => (c.initial_state = true),
      (c) => (c.alias = "Other"),
      (c) => (c.id = "taxis_draft_ffffffffffffffff"),
      (c) => (c.description = "Mine now"),
      (c) => (c.description = c.description.replace('"enabled":false', '"enabled":true')),
      (c) => (c.description = c.description.replace('"expected":null', `"expected":"${"a".repeat(64)}"`)),
      (c) => (c.description = `${c.description}x`),
    ];
    for (const change of changes) {
      const config = stored();
      change(config);
      expect(installedDraft(ID, config), String(change)).toEqual({ kind: "edited" });
      expect(installedDraft(ID, null)).toEqual({ kind: "edited" });
    }
  });

  it("does not take a stored draft the checks refuse, even when the config matches it", () => {
    const bad = draft({ actions: [act("lock.unlock", "lock.front")] });
    expect(installedDraft(ID, draftConfig(ID, bad))).toEqual({ kind: "edited" });
  });

  it("is null for an id that is not a draft's", () => {
    expect(installedDraft("taxis_buttons_0123", stored())).toBeNull();
  });

  it("stays untouched after a rename", () => {
    const renamed = rewrite(
      stored(),
      new Map([
        ["light.study", "light.study_ceiling"],
        ["binary_sensor.study_window", "binary_sensor.office_window"],
        ["input_boolean.flag", "input_boolean.office_flag"],
      ]),
    );
    expect(renamed.count).toBeGreaterThan(3);
    const read = installedDraft(ID, renamed.value);
    expect(read?.kind).toBe("untouched");
    expect(read?.kind === "untouched" && read.draft.actions[0]).toMatchObject({ entityId: "light.study_ceiling" });
  });
});

describe("draftWords", () => {
  const nameOf = (id: string) => house.entities[id]?.name ?? id;

  it("says it from the structure, never from the alias", () => {
    const words = draftWords(
      draft({
        alias: "Harmless night light",
        conditions: [{ type: "dark" }, { type: "time", after: "22:00", before: "06:00", weekdays: ["sat", "sun"] }],
        actions: [act("climate.turn_off", "climate.study"), { type: "delay", seconds: 90 }, act("cover.close_cover", "cover.blind")],
      }),
      nameOf,
    );
    expect(words).toEqual({
      when: ["Study window (binary_sensor.study_window) changes to “on” and stays so for 10 minutes"],
      onlyIf: ["it is dark (the sun is below the horizon)", "the time is after 22:00 and before 06:00, and the day is Saturday, Sunday"],
      then: [
        "turn off Study heating (climate.study). Nothing then protects the room from frost.",
        "wait 1 minute 30 seconds",
        "close Study blind (cover.blind)",
      ],
    });
    expect(JSON.stringify(words)).not.toContain("Harmless");
  });

  it("warns about frost for the off mode too", () => {
    const [line] = draftWords(draft({ actions: [act("climate.set_hvac_mode", "climate.study", { hvac_mode: "off" })] }), nameOf).then;
    expect(line).toMatch(/frost/);
  });

  it("names the entity in a line for every service", () => {
    for (const service of Object.keys(DRAFT_SERVICES)) {
      const [line] = draftWords(draft({ actions: [act(service, "light.study")] }), nameOf).then;
      expect(line, service).toContain("Study light (light.study)");
    }
  });
});

// A draft runs inside Home Assistant, not through act(), so the list is its own.
// Any widening must be a deliberate edit here.
describe("the services a draft may run", () => {
  const percent = { min: 0, max: 100, whole: true, required: true };
  const transition = { min: 0, max: 60 };

  it("are exactly these, with exactly this data", () => {
    expect(DRAFT_SERVICES).toEqual({
      "light.turn_on": { brightness_pct: { min: 1, max: 100, whole: true }, color_temp_kelvin: { min: 1500, max: 9000, whole: true }, transition },
      "light.turn_off": { transition },
      "switch.turn_on": {},
      "switch.turn_off": {},
      "input_boolean.turn_on": {},
      "input_boolean.turn_off": {},
      "fan.turn_on": {},
      "fan.turn_off": {},
      "fan.set_percentage": { percentage: percent },
      "climate.turn_off": {},
      "climate.set_hvac_mode": { hvac_mode: { values: ["off", "heat", "cool", "heat_cool", "auto", "dry", "fan_only"], required: true } },
      "climate.set_temperature": { temperature: { min: -50, max: 150, required: true } },
      "cover.open_cover": {},
      "cover.close_cover": {},
      "cover.stop_cover": {},
      "cover.set_cover_position": { position: percent },
    });
  });

  it("never reach a lock, valve, alarm, script, Home Assistant or an automation", () => {
    const never = /^(lock|valve|alarm_control_panel|script|homeassistant|automation)\./;
    expect(Object.keys(DRAFT_SERVICES).filter((service) => never.test(service))).toEqual([]);
  });
});

describe("text that would read as something else", () => {
  const base = {
    version: 1,
    alias: "Study",
    enabled: false,
    triggers: [{ type: "state", entityId: "binary_sensor.w", to: "on" }],
    conditions: [],
    actions: [{ type: "service", service: "light.turn_on", entityId: "light.l", data: {} }],
    expected: null,
  };

  it('refuses the state "*", which Home Assistant matches with anything', () => {
    expect(draftShapeError({ ...base, triggers: [{ type: "state", entityId: "binary_sensor.w", to: "*" }] })).toMatch(/as a state/);
    expect(draftShapeError({ ...base, conditions: [{ type: "state", entityId: "binary_sensor.w", state: "*" }] })).toMatch(/as a state/);
  });

  it("refuses invisible and direction characters, and keeps a joiner between visible text", () => {
    for (const alias of ["a\u200Bb", "a\u202Eb", "a\u200Eb", "\uFEFFa", "a\u200D", "\u200Ca", "a \u200D b", "\u3164"])
      expect(draftShapeError({ ...base, alias }), JSON.stringify(alias)).not.toBeNull();
    expect(draftShapeError({ ...base, triggers: [{ type: "state", entityId: "binary_sensor.w", to: "o\u200Bn" }] })).not.toBeNull();
    for (const alias of ["\u{1F468}\u200D\u{1F469}", "\u2764\uFE0F\u200D\u{1F525}", "\u0645\u06CC\u200C\u062E"])
      expect(draftShapeError({ ...base, alias }), alias).toBeNull();
  });
});
