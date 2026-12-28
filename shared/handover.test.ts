import { describe, expect, it } from "vitest";

import { buildHierarchy, type RawRegistry } from "../server/model/hierarchy.ts";
import { healthSnapshot } from "../server/health/assemble.ts";
import { blueprintForRecipe, RECIPE_KEYS } from "./blueprints.ts";
import { automationControls, automationJobs, automationLinks, HANDOVER_OUTPUTS, handoverRows, searchTargets, type HandoverRecord } from "./handover.ts";
import { DEFAULT_NAMING } from "./naming.ts";
import { EMPTY_INVENTORY } from "./inventory.ts";
import { EMPTY_PARAMETERS } from "./parameters.ts";

const TAXIS = "taxis_motion_lights_study";
const state = (entity_id: string, value: string, attributes: Record<string, unknown> = {}) => ({ entity_id, state: value, attributes });
const on = (entity_id: string, to = "on") => ({ trigger: "state", entity_id, to });
const is = (entity_id: string, value: string) => ({ condition: "state", entity_id, state: value });
const call = (action: string, entity_id: string) => ({ action, target: { entity_id } });

function home(automations: Record<string, Record<string, unknown> | null>, over: Record<string, string> = {}, inRoom: string[] = [], extra: string[] = []) {
  const states = [
    state("light.study_strip", "off"),
    state("light.study_lamp", "off"),
    state("light.hall", "off"),
    state("light.study_group", "off", { entity_id: ["light.study_strip", "light.study_lamp"] }),
    state("binary_sensor.study_motion", "off", { device_class: "motion" }),
    state("binary_sensor.study_occupied", "off", { device_class: "occupancy" }),
    state("event.study_button", "unknown", { device_class: "button" }),
    state("input_boolean.house_occupied", "on"),
    state("input_boolean.away_mode", "off"),
    state("input_boolean.guest_mode", "off"),
    state("input_boolean.study_pause", "off"),
    state("sensor.study_lux", "10"),
    ...extra.map((id) => state(id, "off")),
    ...Object.entries(automations).map(([id, config]) =>
      state(`automation.${id}`, over[id] ?? (id === TAXIS ? "off" : "on"), { id, friendly_name: (config?.alias as string) ?? id }),
    ),
  ].map((s) => ({ ...s, state: over[s.entity_id] ?? s.state }));
  const raw: RawRegistry = {
    config: {},
    floors: [],
    areas: [{ area_id: "study", name: "Study" }],
    devices: [],
    entities: states.map((s) => ({ entity_id: s.entity_id, platform: "demo", ...(inRoom.includes(s.entity_id) ? { area_id: "study" } : {}) })),
    labels: [],
    categories: { automation: [], script: [], scene: [], helpers: [] },
    states,
  } as unknown as RawRegistry;
  const items = Object.entries(automations).map(([id, config]) => ({
    kind: "automation" as const,
    id,
    entityId: `automation.${id}`,
    name: (config?.alias as string) ?? id,
    urlPath: null,
    editable: config !== null,
    yaml: config === null,
    config,
  }));
  return {
    snapshot: healthSnapshot(raw, buildHierarchy(raw, ""), { items, notes: [] }, null),
    inventory: EMPTY_INVENTORY,
    naming: DEFAULT_NAMING,
    parameters: EMPTY_PARAMETERS,
    changes: [],
    now: 0,
  };
}

const taxis = (input: Record<string, unknown> = {}) => ({
  alias: "Study motion lights",
  use_blueprint: {
    path: "taxis/motion_lights.yaml",
    input: { occupied_entity: "binary_sensor.study_occupied", light_target: "light.study_group", pause_switch: "input_boolean.study_pause", ...input },
  },
});

const mine = {
  [TAXIS]: taxis(),
  lights_on: {
    alias: "Study - lights ON with motion",
    triggers: [on("binary_sensor.study_motion")],
    conditions: [
      is("input_boolean.house_occupied", "on"),
      is("input_boolean.away_mode", "off"),
      { condition: "numeric_state", entity_id: "sensor.study_lux", below: 50 },
    ],
    actions: [call("light.turn_on", "light.study_strip")],
  },
  lights_off: {
    alias: "Study - lights OFF when unoccupied",
    triggers: [on("binary_sensor.study_occupied", "off")],
    conditions: [is("input_boolean.guest_mode", "off")],
    actions: [call("light.turn_off", "light.study_group")],
  },
  button: { alias: "Study - strip button", triggers: [on("event.study_button")], actions: [call("light.toggle", "light.study_strip")] },
  failsafe: {
    alias: "Study - strip failsafe",
    triggers: [{ trigger: "time_pattern", minutes: "/30" }],
    actions: [{ if: [is("input_boolean.away_mode", "on")], then: [call("light.turn_off", "light.study_strip"), call("light.turn_off", "light.hall")] }],
  },
  bedtime: { alias: "Bedtime", triggers: [{ trigger: "time", at: "23:00:00" }], actions: [call("light.turn_off", "light.study_lamp")] },
  unrelated: { alias: "Hall", triggers: [on("binary_sensor.study_motion")], actions: [call("light.turn_on", "light.hall")] },
};

const rowsFor = (input: ReturnType<typeof home>, records: HandoverRecord[] = [], related: Record<string, string[]> = {}) =>
  handoverRows({ ...input, records, related });
const ids = (refs: { entityId: string }[]) => refs.map((r) => r.entityId).sort();

describe("handoverRows", () => {
  it("lists only the automations that drive the same outputs, and says how they match", () => {
    const [row, ...rest] = rowsFor(home(mine));
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ automationId: TAXIS, areaId: "study", recipe: "motion_lights", status: "ready", blockers: [], handedOver: null });
    const by = Object.fromEntries(row.others.map((o) => [o.id, o]));
    expect(Object.keys(by).sort()).toEqual(["bedtime", "button", "failsafe", "lights_off", "lights_on"]);
    expect(Object.fromEntries(row.others.map((o) => [o.id, o.match]))).toEqual({
      bedtime: "unsure",
      button: "button",
      failsafe: "same-job",
      lights_off: "same-job",
      lights_on: "same-job",
    });
    expect(ids(by.lights_on.alsoUses)).toEqual(["binary_sensor.study_motion", "input_boolean.away_mode", "input_boolean.house_occupied", "sensor.study_lux"]);
    expect(ids(by.lights_off.alsoUses)).toEqual(["input_boolean.guest_mode"]);
    expect(ids(by.lights_off.shares)).toEqual(["light.study_group"]);
    expect(ids(by.failsafe.shares)).toEqual(["light.study_strip"]);
    expect(ids(by.failsafe.alsoControls)).toEqual(["light.hall"]);
    expect(ids(by.failsafe.alsoUses)).toEqual(["input_boolean.away_mode"]);
  });

  it("counts nothing that is disabled, and follows scripts", () => {
    const [row] = rowsFor(
      home({
        [TAXIS]: taxis(),
        muted: {
          triggers: [on("binary_sensor.study_motion")],
          actions: [{ ...call("light.turn_on", "light.study_strip"), enabled: false }],
        },
        half: {
          triggers: [{ ...on("binary_sensor.study_motion"), enabled: false }, on("event.study_button")],
          conditions: [{ ...is("input_boolean.away_mode", "off"), enabled: false }],
          actions: [{ repeat: { count: 1, sequence: [call("light.turn_on", "light.study_strip")] } }],
        },
      }),
    );
    expect(row.others).toMatchObject([{ id: "half", match: "button", alsoUses: [{ entityId: "event.study_button" }] }]);
  });

  it("lists one it cannot read from what Home Assistant says uses the outputs", () => {
    const input = home({ [TAXIS]: taxis(), yaml_one: null });
    expect(searchTargets(input)).toContain("light.study_strip");
    expect(searchTargets(home(mine))).toEqual([]);
    const [row] = rowsFor(input, [], { "light.study_strip": ["automation.yaml_one"] });
    expect(row.others).toMatchObject([{ entityId: "automation.yaml_one", editable: false, match: "unsure", alsoControls: [] }]);
    expect(row.warnings).toEqual([]);
  });

  it("blocks on what would not work and warns about what would do nothing", () => {
    const [missing] = rowsFor(home({ [TAXIS]: taxis({ entry_lights: ["light.gone"] }) }));
    expect(missing).toMatchObject({ status: "blocked" });
    expect(missing.blockers.join()).toContain("light.gone");
    const [broken] = rowsFor(home({ [TAXIS]: taxis() }, { [TAXIS]: "unavailable" }));
    expect(broken.status).toBe("blocked");
    const [unread] = rowsFor(home({ [TAXIS]: null }));
    expect(unread).toMatchObject({ status: "blocked", recipe: "motion_lights" });
    const [paused] = rowsFor(home({ [TAXIS]: taxis() }, { "input_boolean.study_pause": "on", "binary_sensor.study_occupied": "unavailable" }));
    expect(paused.status).toBe("ready");
    expect(paused.warnings).toHaveLength(2);
  });

  it("shows records as live or interrupted, also when the automation is gone", () => {
    const record: HandoverRecord = { automationId: TAXIS, name: "Study motion lights", state: "live", at: "2026-01-01", stoodDown: [] };
    expect(rowsFor(home({ [TAXIS]: taxis() }, { [TAXIS]: "on" }))[0]).toMatchObject({ status: "live", handedOver: null });
    expect(rowsFor(home({ [TAXIS]: taxis() }), [record])[0].status).toBe("live");
    expect(rowsFor(home({ [TAXIS]: taxis() }), [{ ...record, state: "switching" }])[0].status).toBe("interrupted");
    expect(rowsFor(home({}), [record])).toMatchObject([{ automationId: TAXIS, status: "interrupted" }]);
  });

  it("changes the token when a config or a state it was made from changes", () => {
    const token = (input: ReturnType<typeof home>) => rowsFor(input)[0].token;
    expect(token(home(mine))).toBe(token(home(mine, { "sensor.study_lux": "900" })));
    expect(token(home(mine))).not.toBe(token(home(mine, { lights_on: "off" })));
    expect(token(home(mine))).not.toBe(token(home({ ...mine, lights_on: { ...mine.lights_on, conditions: [] } })));
  });
});

describe("what Taxis can and can't see", () => {
  const lights = ["light.study_strip", "light.study_lamp"];
  const stock = (input: Record<string, unknown>) => ({ alias: "Stock", use_blueprint: { path: "homeassistant/motion_light.yaml", input } });

  it("resolves the targets of someone else's blueprint", () => {
    const input = { motion_entity: "binary_sensor.study_motion", light_target: { area_id: "study" }, no_motion_wait: 120 };
    const [row] = rowsFor(home({ [TAXIS]: taxis(), stock: stock(input) }, {}, lights));
    expect(row.others).toMatchObject([{ id: "stock", match: "same-job" }]);
    expect(ids(row.others[0].shares)).toEqual(["light.study_lamp", "light.study_strip"]);
    const [without] = rowsFor(home({ [TAXIS]: taxis(), stock: stock({ light_target: { entity_id: "light.study_strip" } }) }));
    expect(without.others).toMatchObject([{ id: "stock", match: "unsure" }]);
  });

  it("resolves plain selector values, and warns about a blueprint in the room that reaches nothing", () => {
    const [plain] = rowsFor(home({ [TAXIS]: taxis(), stock: stock({ rooms: ["study"] }) }, {}, lights));
    expect(ids(plain.others[0].shares)).toEqual(["light.study_lamp", "light.study_strip"]);
    const [blind] = rowsFor(home({ [TAXIS]: taxis(), stock: stock({ room: "somewhere" }) }, {}, ["automation.stock"]));
    expect(blind.others).toEqual([]);
    expect(blind.warnings).toEqual(["Taxis can't see what “Stock” controls. Check it yourself."]);
  });

  it('counts "all" as every entity of the domain', () => {
    const off = { alias: "All off", triggers: [on("binary_sensor.study_motion", "off")], actions: [call("light.turn_off", "all")] };
    const [row] = rowsFor(home({ [TAXIS]: taxis(), off }));
    expect(row.others).toMatchObject([{ id: "off", match: "unsure" }]);
    expect(ids(row.others[0].alsoControls)).toEqual(["light.hall"]);
    const [pressed] = rowsFor(home({ [TAXIS]: taxis(), off: { ...off, triggers: [on("event.study_button")] } }));
    expect(pressed.others).toMatchObject([{ id: "off", match: "button" }]);
  });

  it("says on the row when Home Assistant did not answer about one of its outputs", () => {
    const input = home({ [TAXIS]: taxis(), yaml_one: null });
    const warnings = (...unanswered: string[]) => handoverRows({ ...input, records: [], related: {}, unanswered })[0].warnings;
    expect(warnings("light.study_strip")).toEqual(["Home Assistant didn't answer when Taxis asked what else uses these. Refresh to ask again."]);
    expect(warnings("light.hall")).toEqual([]);
  });

  const mood = { alias: "Mood", triggers: [on("binary_sensor.study_motion")], actions: [{ action: "scene.turn_on", target: { entity_id: "scene.mood" } }] };
  const templated = { alias: "Templated", triggers: [on("binary_sensor.study_motion")], actions: [call("light.turn_on", "{{ states.sensor | list }}")] };

  it("asks Home Assistant about a scene it can't read, and counts one in the room", () => {
    const input = home({ [TAXIS]: taxis(), mood }, {}, [], ["scene.mood"]);
    expect(searchTargets(input)).toContain("light.study_strip");
    expect(rowsFor(input)[0].others).toEqual([]);
    const [asked] = rowsFor(input, [], { "light.study_strip": ["scene.mood"] });
    expect(asked.others).toMatchObject([{ id: "mood", match: "unsure", shares: [{ entityId: "light.study_strip" }] }]);
    const [near] = rowsFor(home({ [TAXIS]: taxis(), mood }, {}, ["scene.mood"], ["scene.mood"]));
    expect(near.others).toMatchObject([{ id: "mood", match: "unsure", shares: [] }]);
  });

  it("names the automations in the room that stay invisible", () => {
    const automations = Object.fromEntries([1, 2, 3, 4].map((n) => [`t${n}`, { ...templated, alias: `T${n}` }]));
    const rooms = Object.keys(automations).map((id) => `automation.${id}`);
    const [row] = rowsFor(home({ [TAXIS]: taxis(), ...automations }, {}, rooms));
    expect(row.others).toEqual([]);
    expect(row.warnings).toEqual(["Taxis can't see what “T1”, “T2”, “T3” and 1 more control. Check them yourself."]);
    expect(rowsFor(home({ [TAXIS]: taxis(), ...automations }))[0].warnings).toEqual([]);
  });

  const FAN = "taxis_bathroom_fan_study";
  it.each([
    ["button", { trigger: "mqtt", topic: "zigbee2mqtt/remote/action" }],
    ["button", { trigger: "state", entity_id: "event.study_button" }],
    ["button", { trigger: "state", entity_id: "sensor.remote_action" }],
    ["button", { trigger: "event.received", target: { entity_id: "event.study_button" } }],
    ["button", { trigger: "event", event_type: "zha_event" }],
    ["button", { trigger: "event", event_type: "hue_event" }],
    ["unsure", { trigger: "webhook", webhook_id: "x" }],
    ["unsure", { trigger: "mqtt", topic: "home/state" }],
    ["same-job", { trigger: "time", at: "07:00:00" }],
    ["same-job", { trigger: "numeric_state", entity_id: "sensor.study_lux", above: 1 }],
    ["unsure", { trigger: "state", entity_id: "switch.wall" }],
    ["unsure", { trigger: "state", entity_id: "input_boolean.away_mode" }],
    ["unsure", { trigger: "state", entity_id: "binary_sensor.wall" }],
    ["unsure", { trigger: "state", entity_id: "sensor.wall_click" }],
    ["same-job", { trigger: "state", entity_id: "binary_sensor.study_motion" }],
  ])("for a recipe not about lights: %s from %j", (match, trigger) => {
    const [row] = rowsFor(
      home(
        {
          [FAN]: { use_blueprint: { path: "taxis/bathroom_fan.yaml", input: { fan_entities: ["fan.study"] } } },
          other: { triggers: [trigger], actions: [call("fan.turn_on", "fan.study")] },
        },
        {},
        [],
        ["fan.study", "sensor.remote_action", "switch.wall", "binary_sensor.wall", "sensor.wall_click"],
      ),
    );
    expect(row.others.map((o) => o.match)).toEqual([match]);
  });

  it("changes the token when what the review showed changes", () => {
    const input = home({ [TAXIS]: taxis(), yaml_one: null });
    const token = (...used: string[]) => rowsFor(input, [], Object.fromEntries(used.map((id) => [id, ["automation.yaml_one"]])))[0].token;
    expect(token("light.study_strip")).not.toBe(token("light.study_strip", "light.study_lamp"));
  });
});

describe("HANDOVER_OUTPUTS", () => {
  it("names only inputs the recipe's blueprint has", () => {
    for (const recipe of RECIPE_KEYS)
      for (const key of HANDOVER_OUTPUTS[recipe]) expect(Object.keys(blueprintForRecipe(recipe).inputs), `${recipe}.${key}`).toContain(key);
  });
});

describe("automationControls", () => {
  const motion = [on("binary_sensor.study_motion")];

  it("gives a single lamp, also through a scene, and nothing that isn't a thing to control", () => {
    const input = home(
      {
        [TAXIS]: taxis(),
        single: { triggers: motion, actions: [call("light.turn_on", "light.study_strip"), call("input_boolean.turn_on", "input_boolean.guest_mode")] },
        scened: { triggers: motion, actions: [{ action: "scene.turn_on", target: { entity_id: "scene.evening" } }] },
        unread: null,
      },
      {},
      [],
      ["scene.evening"],
    );
    input.snapshot.items.push({
      kind: "scene",
      id: "s",
      entityId: "scene.evening",
      name: "Evening",
      yaml: false,
      config: { entities: { "light.study_lamp": {} } },
    });
    expect(automationControls(input)).toEqual({ "automation.single": ["light.study_strip"], "automation.scened": ["light.study_lamp"] });
  });

  it("follows a blueprint's target area", () => {
    const blueprint = { use_blueprint: { path: "x/motion.yaml", input: { light_target: { area_id: "study" } } } };
    expect(automationControls(home({ blueprint }, {}, ["light.study_lamp"]))).toEqual({ "automation.blueprint": ["light.study_lamp"] });
  });

  it("leaves out a blueprint given something pressed and no motion sensor", () => {
    const blueprint = (input: Record<string, unknown>) => ({ use_blueprint: { path: "x/remote.yaml", input } });
    const light_target = { entity_id: "light.study_strip" };
    const remote = blueprint({ button: "event.study_button", light_target });
    const sensor = blueprint({ button: "event.study_button", motion: "binary_sensor.study_motion", light_target });
    const input = home({ remote, sensor });
    expect(Object.keys(automationControls(input))).toEqual(["automation.sensor"]);
  });

  it("keeps what a button or remote starts, and what can't be read, apart from the rest", () => {
    const input = home({
      [TAXIS]: taxis(),
      single: { triggers: motion, actions: [call("light.turn_on", "light.study_strip")] },
      button: { triggers: [on("event.study_button")], actions: [call("light.toggle", "light.study_lamp")] },
      unread: null,
      templated: { triggers: motion, actions: [{ action: "light.turn_on", target: { entity_id: "{{ which }}" } }] },
      notice: { triggers: motion, actions: [{ action: "notify.phone", data: { message: "x" } }] },
    });
    const jobs = automationJobs(input);
    expect(jobs.controls).toEqual({ "automation.single": ["light.study_strip"] });
    expect(jobs.pressed).toEqual({ "automation.button": ["light.study_lamp"] });
    expect(jobs.unread.sort()).toEqual(["automation.templated", "automation.unread"]);
  });

  it("gives the same controls as automationControls, and the triggers automationLinks sees", () => {
    const blueprint = {
      use_blueprint: { path: "x/motion.yaml", input: { motion: "binary_sensor.study_motion", light_target: { entity_id: "light.study_strip" } } },
    };
    const input = home({
      [TAXIS]: taxis(),
      single: { triggers: motion, actions: [call("light.turn_on", "light.study_lamp")] },
      yaml: null,
      blueprint,
    });
    // One Home Assistant has a state for and no stored config at all.
    input.snapshot.states["automation.unlisted"] = { ...input.snapshot.states["automation.yaml"] };
    const jobs = automationJobs(input);
    expect(jobs.controls).toEqual(automationControls(input));
    expect(Object.keys(jobs.controls).sort()).toEqual(["automation.blueprint", "automation.single"]);
    expect(Object.keys(jobs.starts)).toEqual(Object.keys(jobs.controls));
    const links = new Map(automationLinks(input).map((link) => [link.entityId, link.triggers]));
    for (const [entityId, triggers] of Object.entries(jobs.starts)) expect(triggers, entityId).toEqual(links.get(entityId));
    expect(jobs.unread.sort()).toEqual(["automation.unlisted", "automation.yaml"]);
  });

  it("leaves out what only a button starts", () => {
    const button = { triggers: [on("event.study_button")], actions: [call("light.toggle", "light.study_strip")] };
    expect(automationControls(home({ button }))).toEqual({});
  });
});

describe("handoverRows and a draft", () => {
  const DRAFT = "taxis_draft_0123456789abcdef";
  const drives = (target: string) => ({ alias: "Evening", trigger: [on("binary_sensor.study_motion")], action: [call("light.turn_on", target)] });
  const warned = (input: ReturnType<typeof home>, related?: Record<string, string[]>) =>
    rowsFor(input, [], related)[0].warnings.filter((w) => w.includes("made from a description"));

  it("gives a draft no row and no place among the others, readable or not", () => {
    for (const config of [drives("light.study_strip"), null]) {
      const rows = rowsFor(home({ ...mine, [DRAFT]: config }));
      expect(rows.map((r) => r.automationId)).toEqual([TAXIS]);
      expect(rows[0].others.map((o) => o.entityId)).not.toContain(`automation.${DRAFT}`);
    }
  });

  it("warns about a switched-on one on the same lights, and no other", () => {
    expect(warned(home({ ...mine, [DRAFT]: drives("light.study_strip") }))).toHaveLength(1);
    expect(warned(home({ ...mine, [DRAFT]: drives("light.study_strip") }, { [`automation.${DRAFT}`]: "off" }))).toEqual([]);
    expect(warned(home({ ...mine, [DRAFT]: drives("light.hall") }))).toEqual([]);
    const unreadable = home({ ...mine, [DRAFT]: null });
    expect(searchTargets(unreadable)).toContain("light.study_strip");
    expect(warned(unreadable, { "light.study_strip": [`automation.${DRAFT}`] })).toHaveLength(1);
  });
});
