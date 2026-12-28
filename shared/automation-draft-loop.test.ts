import { describe, expect, it } from "vitest";

import { healthSnapshot } from "../server/health/assemble.ts";
import { buildHierarchy, type RawRegistry } from "../server/model/hierarchy.ts";
import { draftLoop, draftStarts, type AutomationLinks } from "./automation-draft-loop.ts";
import { draftConfig, type AutomationDraft } from "./automation-drafts.ts";
import { blueprintForRecipe } from "./blueprints.ts";
import type { ButtonMap } from "./buttons.ts";
import { automationLinks } from "./handover.ts";
import { EMPTY_INVENTORY } from "./inventory.ts";
import { DEFAULT_NAMING } from "./naming.ts";
import { EMPTY_PARAMETERS } from "./parameters.ts";
import { buttonConfig } from "../server/buttons/mapping.ts";

const ID = "taxis_draft_0123456789abcdef";
const OTHER = "taxis_draft_fedcba9876543210";

const draft = (trigger: string, target: string, alias = "New draft"): AutomationDraft => ({
  version: 1,
  alias,
  enabled: false,
  triggers: [{ type: "state", entityId: trigger, to: "on" }],
  conditions: [],
  actions: [{ type: "service", service: `${target.split(".")[0]}.turn_on`, entityId: target, data: {} }],
  expected: null,
});
const on = (entity_id: string) => ({ trigger: "state", entity_id, to: "on" });
const call = (action: string, entity_id: string) => ({ action, target: { entity_id } });
// A user's automation: when `trigger` goes on, switch `target` on.
const user = (trigger: string, target: string, alias: string) => ({
  alias,
  triggers: [on(trigger)],
  actions: [call(`${target.split(".")[0]}.turn_on`, target)],
});

const GROUP = { "light.group": ["light.b", "light.c"] } as Record<string, string[]>;
const members = (id: string) => GROUP[id] ?? [];

type Config = Record<string, unknown> | null;
// A home with these automations (by config id) and scripts.
function home(automations: Record<string, Config>, off: string[] = [], scripts: Record<string, Record<string, unknown>> = {}) {
  const entity = (entity_id: string, state: string, attributes: Record<string, unknown> = {}) => ({ entity_id, state, attributes });
  const states = [
    ...["light.a", "light.b", "light.c", "light.d", "switch.pause"].map((id) => entity(id, "off")),
    entity("light.group", "off", { entity_id: GROUP["light.group"] }),
    ...Object.keys(scripts).map((id) => entity(`script.${id}`, "off")),
    ...Object.keys(automations).map((id) => entity(`automation.${id}`, off.includes(id) ? "off" : "on", { id })),
  ];
  const raw = {
    config: {},
    floors: [],
    areas: [],
    devices: [{ id: "lamp" }],
    entities: states.map((s) => ({ entity_id: s.entity_id, platform: "demo", ...(s.entity_id === "light.d" ? { device_id: "lamp" } : {}) })),
    labels: [],
    categories: { automation: [], script: [], scene: [], helpers: [] },
    states,
  } as unknown as RawRegistry;
  const item = (kind: "automation" | "script", id: string, config: Config) => ({
    kind,
    id,
    entityId: `${kind}.${id}`,
    name: (config?.alias as string) ?? id,
    urlPath: null,
    editable: config !== null,
    yaml: config === null,
    config,
  });
  const items = [
    ...Object.entries(automations).map(([id, config]) => item("automation", id, config)),
    ...Object.entries(scripts).map(([id, config]) => item("script", id, config)),
  ];
  return automationLinks({
    snapshot: healthSnapshot(raw, buildHierarchy(raw, ""), { items, notes: [] }, null),
    inventory: EMPTY_INVENTORY,
    naming: DEFAULT_NAMING,
    parameters: EMPTY_PARAMETERS,
    changes: [],
    now: Date.parse("2026-01-01T12:00:00Z"),
  });
}
const check = (d: AutomationDraft, automations: AutomationLinks[], queued: { id: string; draft: AutomationDraft }[] = []) =>
  draftLoop({ id: ID, draft: d, automations, queued, members });

const refused = (...names: string[]) => ({ refused: true, names: ["New draft", ...names] });

describe("draftStarts", () => {
  it("names the switched-on automations a target starts, groups expanded", () => {
    const links = home(
      {
        [ID]: draftConfig(ID, draft("light.b", "light.a", "Itself")),
        door: user("light.b", "light.d", "Door"),
        group: user("light.group", "light.d", "Group"),
        off: user("light.b", "light.d", "Off one"),
        other: user("light.a", "light.d", "Other"),
      },
      ["off"],
    );
    expect(draftStarts({ id: ID, draft: draft("light.a", "light.b"), automations: links, members })).toEqual(["Door", "Group"]);
    expect(draftStarts({ id: ID, draft: draft("light.a", "light.group"), automations: links, members })).toEqual(["Door", "Group"]);
  });
});

describe("draftLoop", () => {
  it("refuses a draft that starts itself, through a group", () => {
    expect(check(draft("light.group", "light.b"), []).loop).toEqual(refused());
    expect(check(draft("light.b", "light.group"), []).loop).toEqual(refused());
  });

  it("refuses two drafts that start each other, installed or waiting", () => {
    const other = draft("light.b", "light.a", "Other draft");
    expect(check(draft("light.a", "light.b"), [], [{ id: OTHER, draft: other }]).loop).toEqual(refused("Other draft"));
    // Installed and switched off: a draft still counts, it can be turned on.
    const installed = home({ [OTHER]: draftConfig(OTHER, other) }, [OTHER]);
    expect(check(draft("light.a", "light.b"), installed).loop).toEqual(refused("Other draft"));
  });

  it("replaces what is installed under the same id", () => {
    const old = home({ [ID]: draftConfig(ID, draft("light.b", "light.a", "Old")) });
    expect(check(draft("light.a", "light.b"), old).loop).toBeNull();
    const waiting = { id: OTHER, draft: draft("light.c", "light.d", "Changed") };
    const before = home({ [OTHER]: draftConfig(OTHER, draft("light.b", "light.a", "Other")) });
    expect(check(draft("light.a", "light.b"), before, [waiting]).loop).toBeNull();
  });

  it("refuses a loop through the user's automations, of any length", () => {
    const links = home({ first: user("light.b", "light.c", "First"), second: user("light.c", "light.a", "Second") });
    expect(check(draft("light.a", "light.b"), links).loop).toEqual(refused("First", "Second"));
  });

  it("sees a group on either side", () => {
    const into = home({ first: user("light.group", "light.a", "First") });
    expect(check(draft("light.a", "light.c"), into).loop).toEqual(refused("First"));
    const from = home({ first: user("light.c", "light.a", "First") });
    expect(check(draft("light.a", "light.group"), from).loop).toEqual(refused("First"));
  });

  it("follows a script", () => {
    const links = home({ first: { alias: "First", triggers: [on("light.b")], actions: [{ action: "script.go" }] } }, [], {
      go: { sequence: [call("light.turn_on", "light.a")] },
    });
    expect(check(draft("light.a", "light.b"), links).loop).toEqual(refused("First"));
  });

  it("sees a device trigger's entity", () => {
    const links = home({
      first: {
        alias: "First",
        triggers: [{ trigger: "device", device_id: "lamp", domain: "light", type: "turned_on", entity_id: "0123abcd" }],
        actions: [call("light.turn_on", "light.a")],
      },
    });
    expect(check(draft("light.a", "light.d"), links).loop).toEqual(refused("First"));
  });

  it("follows a recipe from its other inputs to its outputs", () => {
    const recipe = {
      alias: "Study motion lights",
      use_blueprint: { path: blueprintForRecipe("motion_lights").path, input: { pause_switch: "switch.pause", light_target: ["light.a"] } },
    };
    const links = home({ taxis_motion_lights_study: recipe });
    expect(links[0]).toMatchObject({ controls: ["light.a"], triggers: ["switch.pause"], unreadable: false });
    expect(check(draft("light.a", "switch.pause"), links).loop).toEqual(refused("Study motion lights"));
  });

  it("follows a button map", () => {
    const map: ButtonMap = {
      version: 1,
      output: "light.a",
      expected: null,
      allowExisting: false,
      bindings: [
        {
          key: "k",
          controlId: "c",
          gestureKey: "g",
          button: "1",
          gesture: "press",
          trigger: { platform: "state", entity_id: "light.b" },
          action: { service: "light.turn_on", entityId: "light.a", data: {} },
          enabled: true,
        },
      ],
    };
    const id = "taxis_buttons_0123456789abcdef0123";
    const links = home({ [id]: buttonConfig(id, "Taxis buttons", map) });
    expect(check(draft("light.a", "light.b"), links).loop).toEqual(refused("Taxis buttons"));
  });

  it("warns, and names the one that is switched off", () => {
    const links = home({ first: user("light.b", "light.c", "First"), second: user("light.c", "light.a", "Second") }, ["second"]);
    expect(check(draft("light.a", "light.b"), links).loop).toEqual({ refused: false, names: ["Second"] });
  });

  it("refuses when another way round is all switched on", () => {
    const links = home({ off: user("light.b", "light.a", "Off one"), live: user("light.b", "light.a", "Live one") }, ["off"]);
    expect(check(draft("light.a", "light.b"), links).loop).toEqual(refused("Live one"));
  });

  it("takes only triggers, never conditions or disabled triggers", () => {
    const links = home({
      first: {
        alias: "First",
        triggers: [on("light.c"), { ...on("light.b"), enabled: false }],
        conditions: [{ condition: "state", entity_id: "light.b", state: "on" }],
        actions: [call("light.turn_on", "light.a")],
      },
    });
    expect(check(draft("light.a", "light.b"), links).loop).toBeNull();
  });

  it("counts what it can't read: YAML, someone else's blueprint, a script it can't see", () => {
    const links = home({
      yaml: null,
      theirs: { alias: "Theirs", use_blueprint: { path: "someone/x.yaml", input: { a: "light.b", b: "light.a" } } },
      blind: { alias: "Blind", triggers: [on("light.c")], actions: [{ action: "script.turn_on", target: { entity_id: "script.gone" } }] },
      fine: user("light.c", "light.d", "Fine"),
    });
    expect(check(draft("light.a", "light.b"), links)).toEqual({ loop: null, unreadable: 3 });
  });

  it("is quick for 300 automations in a chain", () => {
    const chain = Array.from({ length: 300 }, (_, i): AutomationLinks => ({
      id: `u${i}`,
      entityId: `automation.u${i}`,
      name: `U${i}`,
      on: true,
      controls: [`light.n${i + 1}`],
      triggers: [`light.n${i}`],
      unreadable: false,
    }));
    expect(check(draft("light.n300", "light.n0"), chain).loop?.names).toHaveLength(301);
  });

  it("copes with 300 automations on the same few entities and a large group", () => {
    const shared = ["light.e0", "light.e1", "light.e2", "light.e3", "light.group"];
    const many = Array.from({ length: 100 }, (_, i) => `light.m${i}`);
    const dense = Array.from({ length: 300 }, (_, i): AutomationLinks => ({
      id: `u${i}`,
      entityId: `automation.u${i}`,
      name: `U${i}`,
      on: true,
      controls: shared,
      triggers: shared,
      unreadable: false,
    }));
    const found = draftLoop({ id: ID, draft: draft("light.m1", "light.e0"), automations: dense, members: (id) => (id === "light.group" ? many : []) });
    expect(found.loop?.refused).toBe(true);
  });

  it("follows an automation that runs another, or the draft itself", () => {
    const links = home({
      first: { alias: "First", triggers: [on("light.b")], actions: [call("automation.trigger", "automation.second")] },
      second: { alias: "Second", triggers: [on("light.d")], actions: [call("light.turn_on", "light.a")] },
    });
    expect(check(draft("light.a", "light.b"), links).loop).toEqual(refused("First", "Second"));
    // Installed already: something the draft starts runs it again.
    const installed = home({
      [ID]: draftConfig(ID, draft("light.a", "light.b")),
      first: { alias: "First", triggers: [on("light.b")], actions: [call("automation.trigger", `automation.${ID}`)] },
    });
    expect(check(draft("light.a", "light.b"), installed).loop).toEqual(refused("First"));
  });

  it("counts a switched-off automation as running only when it is run by automation.trigger", () => {
    const home2 = (action: string) =>
      home(
        {
          first: { alias: "First", triggers: [on("light.b")], actions: [call(action, "automation.second")] },
          second: { alias: "Second", triggers: [on("light.d")], actions: [call("light.turn_on", "light.a")] },
        },
        ["second"],
      );
    expect(check(draft("light.a", "light.b"), home2("automation.trigger")).loop).toEqual(refused("First", "Second"));
    for (const action of ["automation.turn_on", "automation.turn_off", "automation.toggle"])
      expect(check(draft("light.a", "light.b"), home2(action)).loop, action).toBeNull();
    const byState = home({ first: user("light.b", "light.c", "First"), second: user("light.c", "light.a", "Second") }, ["second"]);
    expect(check(draft("light.a", "light.b"), byState).loop).toEqual({ refused: false, names: ["Second"] });
  });

  it("has no loop for a draft that switches off what started it, and keeps longer cycles", () => {
    const off: AutomationDraft = { ...draft("light.a", "light.a"), actions: [{ type: "service", service: "light.turn_off", entityId: "light.a", data: {} }] };
    expect(check(off, []).loop).toBeNull();
    const back = home({ first: { alias: "First", triggers: [on("light.a")], actions: [call("light.turn_on", "light.a")] } });
    expect(check(off, back).loop).toEqual(refused("First"));
  });
});
