import { describe, expect, it } from "vitest";

import { RECIPE_KEYS } from "../../shared/blueprints/types.ts";
import { RECIPE_WORDS } from "../../shared/recipe-words.ts";
import { describeAutomation, hierarchyLookup, plain, runWords, UNREADABLE } from "../../shared/automation-words.ts";
import type { AutomationRun } from "../../shared/automation-explanation.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { summarizeAutomationConfig } from "./automation-trace.ts";

const entity = (entityId: string, name: string, deviceClass: string | null = null, unit: string | null = null) => ({
  entityId,
  name,
  domain: entityId.split(".")[0],
  deviceClass,
  unit,
});
const h = {
  entities: Object.fromEntries(
    [
      entity("binary_sensor.hall_motion", "Hall motion", "motion"),
      entity("binary_sensor.front_door", "Front door", "door"),
      entity("sensor.hall_lux", "Hall lux", "illuminance", "lx"),
      entity("sensor.message", "Last message"),
      entity("light.hall", "Hall lights"),
      entity("event.remote", "Hall remote"),
      entity("event.other", "Other remote"),
      entity("sensor.action", "Door switch"),
    ].map((e) => [e.entityId, e]),
  ),
  areas: { hall: { id: "hall", name: "Hall" } },
  devices: { button: { id: "button", name: "Bedroom button" } },
  labels: {},
  floors: [],
} as unknown as Hierarchy;
const SECRET = "private_example_token";
const ctx = { h, redact: (text: string) => text.replaceAll(SECRET, "[redacted]") };
const look = hierarchyLookup(h);
const summarize = (config: unknown) => summarizeAutomationConfig(config, ctx)!;
const sentence = (config: unknown) => describeAutomation(summarize(config), look).sentence;

const motion = { trigger: "state", entity_id: "binary_sensor.hall_motion", to: "on" };
const lights = { action: "light.turn_on", target: { entity_id: "light.hall" } };

describe("what an automation does, in words", () => {
  it("says trigger, condition and action by name", () => {
    expect(sentence({ triggers: [motion], actions: [lights] })).toBe("When Hall motion turns on, turn on Hall lights.");
    const config = { triggers: [motion], conditions: [{ condition: "numeric_state", entity_id: "sensor.hall_lux", below: 30 }], actions: [lights] };
    expect(sentence(config)).toBe("When Hall motion turns on, if Hall lux is below 30 lx, turn on Hall lights.");
    const words = describeAutomation(summarize(config), look);
    expect([words.when, words.onlyIf, words.then].map((list) => list.map(plain))).toEqual([
      ["Hall motion turns on"],
      ["Hall lux is below 30 lx"],
      ["Turn on Hall lights"],
    ]);
  });

  it("reads the added trigger fields", () => {
    const triggers = [
      { trigger: "state", entity_id: "binary_sensor.front_door", to: "off", for: "00:05:00" },
      { trigger: "numeric_state", entity_id: "sensor.hall_lux", above: 20, for: { minutes: 2 } },
    ];
    expect(sentence({ triggers, actions: [lights] })).toBe(
      "When Front door has been closed for 5 minutes or Hall lux goes above 20 lx and stays there for 2 minutes, turn on Hall lights.",
    );
    expect(sentence({ triggers: [{ trigger: "sun", event: "sunset", offset: "-00:30:00" }], actions: [lights] })).toBe(
      "When it is 30 minutes before sunset, turn on Hall lights.",
    );
    expect(sentence({ triggers: [{ trigger: "time", at: "07:00:00" }], actions: [lights] })).toBe("When it is 07:00, turn on Hall lights.");
    expect(sentence({ triggers: [{ trigger: "state", entity_id: "event.remote", attribute: "event_type", to: "Double press" }], actions: [lights] })).toBe(
      "When Hall remote is pressed twice, turn on Hall lights.",
    );
  });

  it("says branches, delays, templates and many conditions as they are", () => {
    const actions = [
      {
        if: [{ condition: "state", entity_id: "light.hall", state: "off" }],
        then: [lights],
        else: [{ delay: 5 }, { action: "light.turn_off", target: { area_id: "hall" } }],
      },
    ];
    expect(sentence({ triggers: [motion], actions })).toBe(
      "When Hall motion turns on, depending on the situation, turn on Hall lights or after a wait, turn off the lights in Hall.",
    );
    const conditions = [{ condition: "template", value_template: "{{ true }}" }];
    expect(sentence({ triggers: [motion], conditions, actions: [lights] })).toBe(
      "When Hall motion turns on, if a custom template is true, turn on Hall lights.",
    );
    expect(sentence({ triggers: [motion], conditions: ["{{ 1 }}", conditions[0], { condition: "sun", after: "sunset" }], actions: [lights] })).toBe(
      "When Hall motion turns on, if a custom template is true and it is after sunset, turn on Hall lights.",
    );
    const three = ["sunset", "sunrise", "sunset"].map((after, index) => ({ condition: "sun", after, after_offset: index * 60 }));
    expect(sentence({ triggers: [motion], conditions: three, actions: [lights] })).toBe(
      "When Hall motion turns on, if 3 conditions are met, turn on Hall lights.",
    );
    expect(sentence({ triggers: [motion], actions: [{ action: "{{ 'light.turn_on' }}" }] })).toBe(
      "When Hall motion turns on, do what a custom template picks.",
    );
  });

  it("keeps the grouping of an and inside an or", () => {
    const both = {
      condition: "and",
      conditions: [
        { condition: "state", entity_id: "light.hall", state: "on" },
        { condition: "sun", after: "sunset" },
      ],
    };
    const conditions = [{ condition: "or", conditions: [both, { condition: "state", entity_id: "binary_sensor.front_door", state: "on" }] }];
    const words = describeAutomation(summarize({ triggers: [motion], conditions, actions: [lights] }), look);
    expect(words.onlyIf.map(plain)).toEqual(["either Hall lights is on and it is after sunset or Front door is open"]);
  });

  it("says when more than 16 entries were left out", () => {
    const summary = summarize({ triggers: Array.from({ length: 17 }, (_, n) => ({ trigger: "time", at: `${n}:00` })), actions: [lights] });
    expect(summary.limited).toBe(true);
    expect(describeAutomation(summary, look).when.map(plain).at(-1)).toBe("and more");
  });

  it("is honest about a blueprint and about what can't be read, and never says it does nothing", () => {
    const blueprint = {
      use_blueprint: { path: "someone/motion_light.yaml", input: { sensor: "binary_sensor.hall_motion", light: { entity_id: ["light.hall"] } } },
    };
    expect(sentence(blueprint)).toBe("Uses the blueprint “motion light”, with Hall motion and Hall lights.");
    expect(sentence({ use_blueprint: {} })).toBe("Uses a blueprint.");
    expect(describeAutomation(null, look).sentence).toBe(UNREADABLE);
    expect(sentence({})).toBe(UNREADABLE);
    expect(sentence({ triggers: [motion], actions: [] })).toBe("When Hall motion turns on, Taxis can't tell what it does.");
  });

  it("keeps secrets and free text out of the projection", () => {
    const summary = summarize({
      triggers: [
        { trigger: "state", entity_id: "sensor.message", to: "sk-live-9fj3k2hd8s", from: SECRET },
        { trigger: "event", event_type: "https://example.test/hook", event_data: { command: SECRET } },
        { trigger: "webhook", webhook_id: "hook9fj3k2" },
        { trigger: "device", type: SECRET, subtype: "please open the door and let them in now" },
      ],
      conditions: [
        { condition: "state", entity_id: "sensor.message", state: "meet me at the usual place" },
        { condition: "state", entity_id: "light.hall", attribute: "access_token", state: "abc" },
      ],
      actions: [{ action: "notify.someone", data: { message: "do_not_return", url: "https://example.test" } }],
    });
    expect(JSON.stringify(summary)).not.toMatch(/sk-live|private_example|example\.test|hook9|please|meet me|do_not_return|access_token|abc/);
    expect(describeAutomation(summary, look).sentence).toContain("send a notification");
  });
});

describe("a recipe of Taxis", () => {
  it.each(RECIPE_KEYS)("%s has a sentence of its own", (key) => {
    const { inputs } = RECIPE_WORDS[key];
    const input = Object.fromEntries(inputs.map((name) => [name, "light.hall"]));
    const text = sentence({ use_blueprint: { path: `taxis/${key}.yaml`, input } });
    expect(text).not.toContain("blueprint");
    expect(text).toMatch(/\.$/);
    if (inputs.length) expect(text).toContain("Hall lights");
  });

  it("leaves other people's blueprints as they are", () => {
    expect(sentence({ use_blueprint: { path: "someone/motion_lights.yaml" } })).toBe("Uses the blueprint “motion lights”.");
  });
});

describe("button presses", () => {
  const device = (type: string, subtype: string) => ({
    triggers: [{ trigger: "device", device_id: "button", domain: "mqtt", type, subtype }],
    actions: [lights],
  });
  const used = { trigger: "state", entity_id: "event.remote" };
  const was = (value: string, id = "event.remote") => ({ condition: "state", entity_id: id, attribute: "event_type", state: value });
  const starts = (config: unknown) => sentence(config).replace(/, turn on Hall lights\.$/, "");

  it.each([
    ["action", "single", "Bedroom button is pressed once"],
    ["action", "double", "Bedroom button is pressed twice"],
    ["action", "triple", "Bedroom button is pressed three times"],
    ["action", "long_press", "Bedroom button is long-pressed"],
    ["action", "hold", "Bedroom button is held"],
    ["action", "release", "Bedroom button is released"],
    ["action", "1_single", "button 1 of Bedroom button is pressed once"],
    ["action", "initial_press", "Bedroom button is pressed once"],
    ["action", "4_click", "Bedroom button is pressed (“4_click”)"],
    ["remote_button_short_press", "1", "button 1 of Bedroom button is pressed once"],
    ["remote_button_double_press", "button_2", "button 2 of Bedroom button is pressed twice"],
  ])("says a device trigger %s %s", (type, subtype, words) => {
    expect(starts(device(type, subtype))).toBe(`When ${words}`);
  });

  it("says an action sensor's press", () => {
    expect(starts({ triggers: [{ trigger: "state", entity_id: "sensor.action", to: "Single press" }], actions: [lights] })).toBe(
      "When Door switch is pressed once",
    );
  });

  it("folds a condition on the triggering button's press into the when", () => {
    const config = { triggers: [used], conditions: [was("Single press")], actions: [lights] };
    expect(sentence(config)).toBe("When Hall remote is pressed once, turn on Hall lights.");
    expect(describeAutomation(summarize(config), look).onlyIf).toEqual([]);
    expect(starts({ ...config, conditions: [was("4_click")] })).toBe("When Hall remote is pressed (“4_click”)");
  });

  it("keeps the condition when it is another button, inside an or, or not the only way in", () => {
    for (const config of [
      { triggers: [used], conditions: [was("single", "event.other")], actions: [lights] },
      { triggers: [used], conditions: [{ condition: "or", conditions: [was("single"), was("double")] }], actions: [lights] },
      { triggers: [used, { trigger: "state", entity_id: "event.other" }], conditions: [was("single")], actions: [lights] },
    ])
      expect(describeAutomation(summarize(config), look).onlyIf).toHaveLength(1);
  });
});

describe("what the last run did, in words", () => {
  const run = (outcome: AutomationRun["outcome"], steps: AutomationRun["steps"]) => ({ outcome, steps }) as AutomationRun;
  const condition = { kind: "condition" as const, at: "", passed: false, error: false, entityId: "sensor.hall_lux", state: null };
  const failed = { ...condition, path: "condition/0/entity_id/0", reading: { value: 45, below: 30, above: null, unit: "lx" } };

  it("names the cause only when the record establishes it", () => {
    expect(runWords(run("condition_failed", [failed]), look)).toBe("it started, but did nothing, because Hall lux was 45 lx and it needs less than 30 lx.");
    // Inside an "or" or a "not", one failed child is not the reason.
    expect(runWords(run("condition_failed", [{ ...failed, path: "condition/0/conditions/1" }]), look)).toBe(
      "it started, but stopped because a condition was not met.",
    );
  });

  it("says which press it was and which it needs", () => {
    const state = { actual: "Double press", wanted: "Single press", attribute: "event_type" };
    const press = { ...condition, path: "condition/0/entity_id/0", entityId: "event.remote", reading: null, state };
    expect(runWords(run("condition_failed", [press]), look)).toBe("it started, but did nothing, because it was a double press and it needs a single press.");
  });

  it("says what Home Assistant sent", () => {
    const sent = {
      kind: "action" as const,
      at: "",
      path: "action/0",
      service: "light.turn_on",
      targets: [{ kind: "entity" as const, id: "light.hall" }],
      status: "sent" as const,
      otherTargets: false,
    };
    expect(runWords(run("finished", [sent]), look)).toBe("it ran and Home Assistant sent: turn on Hall lights.");
  });
});
