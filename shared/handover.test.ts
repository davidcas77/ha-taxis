import { describe, expect, it } from "vitest";

import { buildHierarchy, type RawRegistry } from "../server/model/hierarchy.ts";
import { healthSnapshot } from "../server/health/assemble.ts";
import { blueprintForRecipe, RECIPE_KEYS } from "./blueprints.ts";
import { HANDOVER_OUTPUTS, handoverRows, searchTargets, type HandoverRecord } from "./handover.ts";
import { DEFAULT_NAMING } from "./naming.ts";
import { EMPTY_INVENTORY } from "./inventory.ts";
import { EMPTY_PARAMETERS } from "./parameters.ts";

const TAXIS = "taxis_motion_lights_study";
const state = (entity_id: string, value: string, attributes: Record<string, unknown> = {}) => ({ entity_id, state: value, attributes });
const on = (entity_id: string, to = "on") => ({ trigger: "state", entity_id, to });
const is = (entity_id: string, value: string) => ({ condition: "state", entity_id, state: value });
const call = (action: string, entity_id: string) => ({ action, target: { entity_id } });

function home(automations: Record<string, Record<string, unknown> | null>, over: Record<string, string> = {}) {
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
    ...Object.entries(automations).map(([id, config]) =>
      state(`automation.${id}`, over[id] ?? (id === TAXIS ? "off" : "on"), { id, friendly_name: (config?.alias as string) ?? id }),
    ),
  ].map((s) => ({ ...s, state: over[s.entity_id] ?? s.state }));
  const raw: RawRegistry = {
    config: {},
    floors: [],
    areas: [{ area_id: "study", name: "Study" }],
    devices: [],
    entities: states.map((s) => ({ entity_id: s.entity_id, platform: "demo" })),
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

describe("HANDOVER_OUTPUTS", () => {
  it("names only inputs the recipe's blueprint has", () => {
    for (const recipe of RECIPE_KEYS)
      for (const key of HANDOVER_OUTPUTS[recipe]) expect(Object.keys(blueprintForRecipe(recipe).inputs), `${recipe}.${key}`).toContain(key);
  });
});
