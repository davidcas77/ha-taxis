// Applying an automation made from a description, over invented houses: what is
// written, what is refused, and what else treats a draft as one of its own.

import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";

import { buildMockRegistry, handleMock, type MockHome } from "../../scripts/mock-ha-core.ts";
import { blueprintForRecipe } from "../../shared/blueprints.ts";
import { changeFields, draftDescription } from "../../shared/change-description.ts";
import { validateInput } from "../../shared/changes.ts";
import { canonicalConfig, draftConfig, draftContextError, installedDraft, type AutomationDraft } from "../../shared/automation-drafts.ts";
import { EMPTY_INVENTORY } from "../../shared/inventory.ts";
import { areaCodes, DEFAULT_NAMING } from "../../shared/naming.ts";
import { EMPTY_PARAMETERS, setParameter } from "../../shared/parameters.ts";
import { runtimeIds } from "../../shared/recipes.ts";
import type { Change, ChangeInput } from "../../shared/types.ts";
import { testStore } from "../ai/test-store.ts";
import { createApp } from "../app.ts";
import { buttonFixture } from "../buttons/fixture.ts";
import { buttonHash } from "../buttons/identity.ts";
import { buttonInventoryFingerprint, planButtonAssignment } from "../buttons/mapping.ts";
import type { HaConfig } from "../ha/rest.ts";
import { installedFrom } from "../health/assemble.ts";
import { buildHierarchy, type RawRegistry } from "../model/hierarchy.ts";
import { fakeHa } from "../references/fake-ha.ts";
import { rewrite } from "../references/rewrite.ts";
import { settingsStore } from "../settings.ts";
import { applyAll } from "./all.ts";
import { draftHouse, readCoverClasses, type DraftData, type DraftSettings } from "./automation-drafts.ts";
import { applyHistory } from "./history.ts";
import { applyAutomationChanges, readInstalled, type RecipeIO } from "./recipes.ts";
import { changeStore } from "./store.ts";

const ID = "taxis_draft_0123456789abcdef";
const OTHER = "taxis_draft_fedcba9876543210";
const SETTINGS: DraftSettings = { inventory: EMPTY_INVENTORY, naming: DEFAULT_NAMING, parameters: EMPTY_PARAMETERS };
const TRIGGER = "binary_sensor.draft_window";
const LAMP = "light.draft_lamp";

const call = (service: string, entityId: string) => ({ type: "service" as const, service, entityId, data: {} });
const draft = (over: Partial<AutomationDraft> = {}): AutomationDraft => ({
  version: 1,
  alias: "Study window",
  enabled: false,
  triggers: [{ type: "state", entityId: TRIGGER, to: "on" }],
  conditions: [],
  actions: [call("light.turn_on", LAMP)],
  expected: null,
  ...over,
});
const fields = (id: string, d: AutomationDraft) => ({ automation_id: id, alias: d.alias, draft: d });
const change = (id: string, d: AutomationDraft, n = 1): Change => ({
  id: n,
  kind: "automation",
  op: d.expected === null ? "create" : "update",
  targetId: id,
  scope: null,
  before: {},
  after: fields(id, d),
  createdAt: "2026-01-01T00:00:00Z",
});
const hash = (config: unknown) => buttonHash(canonicalConfig(config));
const assignment = (read: Awaited<ReturnType<ReturnType<typeof buttonFixture>["read"]>>) => ({
  controlId: "device:remote1",
  gestureKey: read.inventory.controls.find((c) => c.id === "device:remote1")!.gestures[0].key,
  action: { entityId: "light.bedroom_main", service: "light.toggle", data: {} },
  enabled: true,
  allowExisting: false,
  fingerprint: buttonInventoryFingerprint(read.inventory),
  changesVersion: "0".repeat(16),
});

function addEntity(home: MockHome, entity_id: string, state = "off", attributes: Record<string, unknown> = {}) {
  home.entities.push({ entity_id, platform: "demo", unique_id: entity_id });
  home.states.push({ entity_id, state, attributes });
}

function setup() {
  const home = buildMockRegistry();
  addEntity(home, TRIGGER, "off", { device_class: "window" });
  addEntity(home, LAMP);
  addEntity(home, "light.draft_other");
  const fake = fakeHa(home);
  const install = (id: string, config: HaConfig, state = "off") => {
    home.automations[id] = structuredClone(config);
    home.entities.push({ entity_id: `automation.${id}`, platform: "automation", unique_id: id });
    home.states.push({ entity_id: `automation.${id}`, state, attributes: { id } });
  };
  const state = (id: string) => home.states.find((s) => s.attributes?.id === id)?.state;
  const io = (over: Partial<RecipeIO> = {}): RecipeIO => ({
    ha: fake.ha,
    rest: fake.api,
    readFresh: fake.readFresh,
    settings: SETTINGS,
    sleep: async () => {},
    ...over,
  });
  const apply = (changes: Change[], over: Partial<RecipeIO> = {}) => applyAutomationChanges(changes, io(over));
  return { home, fake, install, state, apply };
}

describe("validateInput", () => {
  const input = (f: Record<string, unknown>): ChangeInput => ({ kind: "automation", op: "create", fields: f as ChangeInput["fields"] });

  it("takes a draft, and nothing else with it", () => {
    expect(validateInput(input(fields(ID, draft())))).toBeNull();
    for (const [extra, message] of [
      [{ recipe: "motion_lights" }, /only its id/],
      [{ button_map: {} }, /./],
      [{ alias: "Another name" }, /alias/],
      [{ automation_id: "taxis_motion_lights_study" }, /isn't the id/],
      [{ draft: { ...draft(), enabled: true } }, /switched off/],
      [{ draft: "text" }, /./],
    ] as const)
      expect(validateInput(input({ ...fields(ID, draft()), ...extra })), JSON.stringify(extra)).toMatch(message);
    expect(validateInput({ ...input(fields(ID, draft())), space: { labelId: "a", areaIds: [] } })).toMatch(/no Space/);
  });

  it("keeps a recipe and a button map off a draft id", () => {
    expect(validateInput(input({ automation_id: ID, recipe: "motion_lights", area_id: "study", alias: "A" }))).toMatch(/made from a description/);
    expect(validateInput(input({ automation_id: ID, alias: "A", button_map: {} }))).toMatch(/./);
  });

  it("needs no area and no stored baseline in the change list", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE changes (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, op TEXT NOT NULL, target_id TEXT NOT NULL,
      scope TEXT, before TEXT NOT NULL, after TEXT NOT NULL, created_at TEXT NOT NULL)`);
    const store = changeStore(db);
    expect(store.add(input(fields(ID, draft())), buildHierarchy(buildMockRegistry(), ""), { some: "config" })).toBeNull();
    expect(store.list()[0]).toMatchObject({ targetId: ID, before: {} });
  });

  it("is described in words: what a new one does, and only the switch for an update", () => {
    expect(changeFields(change(ID, draft()))).toEqual([]);
    expect(draftDescription(change(ID, draft()), (id) => id)).toEqual({
      title: "Install automation “Study window”, switched off",
      sections: [
        { label: "When", lines: [`${TRIGGER} (${TRIGGER}) changes to “on”`] },
        { label: "Then", lines: [`turn on ${LAMP} (${LAMP})`] },
      ],
    });
    const expected = "a".repeat(64);
    expect(draftDescription(change(ID, draft({ enabled: true, expected })), (id) => id)).toEqual({ title: "Turn on “Study window”", sections: [] });
    expect(draftDescription(change(ID, draft({ expected })), (id) => id)?.title).toBe("Turn off “Study window”");
    expect(draftDescription({ ...change(ID, draft()), after: { draft: { nonsense: 1 } } }, (id) => id)?.title).toMatch(/can't read/);
  });
});

describe("applying a draft", () => {
  it("installs it switched off, reads it back, and writes nothing the second time", async () => {
    const t = setup();
    expect(await t.apply([change(ID, draft())])).toEqual([{ changeId: 1, ok: true, message: "Automation saved and checked: it is off." }]);
    expect(t.home.automations[ID]).toEqual(draftConfig(ID, draft()));
    expect(t.state(ID)).toBe("off");
    expect((await t.apply([change(ID, draft())]))[0].ok).toBe(true);
    expect(t.fake.writes().rest).toHaveLength(1);
  });

  it("never installs a new draft switched on, whatever the client sent", async () => {
    const t = setup();
    const [result] = await t.apply([change(ID, draft({ enabled: true }))]);
    expect(result).toMatchObject({ ok: false, message: "A new draft has to arrive switched off." });
    expect(t.fake.writes().rest).toEqual([]);
  });

  it("refuses a new draft whose id is taken", async () => {
    const t = setup();
    t.install(ID, { id: ID, alias: "Someone's" });
    expect((await t.apply([change(ID, draft())]))[0]).toMatchObject({ ok: false, message: expect.stringMatching(/already has/) });
    expect(t.fake.writes().rest).toEqual([]);
  });

  const turnOn = (stored: HaConfig, over: Partial<AutomationDraft> = {}) => change(ID, draft({ enabled: true, expected: hash(stored), ...over }));

  it("switches an untouched draft on and off", async () => {
    const t = setup();
    const stored = draftConfig(ID, draft());
    t.install(ID, stored);
    expect((await t.apply([turnOn(stored)]))[0]).toMatchObject({ ok: true, message: "Automation saved and checked: it is on." });
    expect(t.state(ID)).toBe("on");
    const now = t.home.automations[ID];
    expect((await t.apply([change(ID, draft({ expected: hash(now) }))]))[0].ok).toBe(true);
    expect(t.state(ID)).toBe("off");
  });

  it("switches one on again that was switched off without its config changing", async () => {
    const t = setup();
    const stored = draftConfig(ID, draft({ enabled: true }));
    t.install(ID, stored, "off");
    expect((await t.apply([turnOn(stored)]))[0].ok).toBe(true);
    expect(t.state(ID)).toBe("on");
    expect(t.fake.writes().rest.map((w) => (w.body as HaConfig).initial_state)).toEqual([false, true]);
  });

  it("lets an update change nothing but on and off", async () => {
    const t = setup();
    const stored = draftConfig(ID, draft());
    t.install(ID, stored);
    for (const over of [{ actions: [call("light.turn_on", "light.draft_other")] }, { alias: "Renamed" }]) {
      const [result] = await t.apply([turnOn(stored, over)]);
      expect(result, JSON.stringify(over)).toMatchObject({ ok: false, message: "A change to an installed draft can only switch it on or off." });
    }
    expect(t.fake.writes().rest).toEqual([]);
  });

  it("leaves an edited, foreign, changed or missing config alone", async () => {
    const stored = draftConfig(ID, draft());
    for (const [current, message] of [
      [{ ...stored, mode: "restart" }, /edited in Home Assistant/],
      [{ id: ID, alias: "Foreign", trigger: [], action: [] }, /edited in Home Assistant/],
      [null, /gone or was edited/],
    ] as const) {
      const t = setup();
      if (current) t.install(ID, current);
      expect((await t.apply([turnOn(stored)]))[0]).toMatchObject({ ok: false, message: expect.stringMatching(message) });
      expect(t.fake.writes().rest).toEqual([]);
    }
    const t = setup();
    t.install(ID, stored);
    expect((await t.apply([turnOn(stored, { expected: "a".repeat(64) })]))[0]).toMatchObject({ ok: false, message: expect.stringMatching(/changed since/) });
    expect(t.fake.writes().rest).toEqual([]);
  });

  it.each([
    ["an entity disabled since", (t: ReturnType<typeof setup>) => void (t.home.entities.find((e) => e.entity_id === LAMP)!.disabled_by = "user"), /disabled/],
    [
      "a loop that appeared",
      (t: ReturnType<typeof setup>) =>
        t.install(
          "back",
          { alias: "Back", triggers: [{ trigger: "state", entity_id: LAMP }], actions: [{ action: "light.turn_on", target: { entity_id: TRIGGER } }] },
          "on",
        ),
      /start itself again/,
    ],
    [
      "a failed read of another automation",
      (t: ReturnType<typeof setup>) => {
        t.install("flaky", { alias: "Flaky" });
        t.fake.restStatus = (method, path) => (method === "GET" && path.endsWith("/flaky") ? 500 : null);
      },
      /couldn't read/,
    ],
    ["a house that can't be read", (t: ReturnType<typeof setup>) => void t.fake.failRead.add("get_services"), /couldn't read/],
  ])("switches off and refuses to switch on: %s", async (_, happens, message) => {
    for (const enabled of [true, false]) {
      const t = setup();
      const stored = draftConfig(ID, draft({ enabled: !enabled }));
      t.install(ID, stored, enabled ? "off" : "on");
      happens(t);
      const [result] = await t.apply([change(ID, draft({ enabled, expected: hash(stored) }))]);
      if (enabled) expect(result).toMatchObject({ ok: false, message: expect.stringMatching(message) });
      else expect(result).toMatchObject({ ok: true, message: "Automation saved and checked: it is off." });
      expect(t.state(ID)).toBe("off");
    }
  });

  it("switches off a draft whose cover was relabelled as a garage since", async () => {
    for (const enabled of [true, false]) {
      const t = setup();
      addEntity(t.home, "cover.draft_blind", "closed", { device_class: "garage" });
      const actions = [call("cover.open_cover", "cover.draft_blind")];
      const stored = draftConfig(ID, draft({ actions, enabled: !enabled }));
      t.install(ID, stored, enabled ? "off" : "on");
      const [result] = await t.apply([change(ID, draft({ actions, enabled, expected: hash(stored) }))]);
      expect(result.ok).toBe(!enabled);
      expect(t.state(ID)).toBe("off");
    }
  });

  it("keeps every check for a new draft, although it is off", async () => {
    const t = setup();
    t.fake.failRead.add("get_services");
    expect((await t.apply([change(ID, draft())]))[0].ok).toBe(false);
    expect(t.fake.writes().rest).toEqual([]);
  });

  it("still applies over a config saved with its keys in another order and spelled the new way", async () => {
    const t = setup();
    const written = draftConfig(ID, draft());
    const { trigger, condition, action, ...rest } = written as { trigger: Record<string, unknown>[]; condition: unknown; action: Record<string, unknown>[] };
    const respelled = {
      actions: action.map(({ service, ...a }) => ({ ...a, action: service })),
      conditions: condition,
      triggers: trigger.map(({ platform, ...x }) => ({ ...x, trigger: platform })),
      ...Object.fromEntries(Object.entries(rest).reverse()),
    };
    t.install(ID, respelled);
    expect((await t.apply([turnOn(written)]))[0]).toMatchObject({ ok: true });
    expect(t.state(ID)).toBe("on");
  });

  it("refuses the draft, not the recipe, when a stored config can't be read", async () => {
    const t = setup();
    t.install("flaky", { alias: "Flaky" });
    t.fake.restStatus = (method, path) => (method === "GET" && path.endsWith("/flaky") ? 500 : null);
    const bp = blueprintForRecipe("motion_lights");
    t.home.blueprints = { ...t.home.blueprints, [bp.path]: bp.yaml };
    const recipe: Change = {
      ...change("taxis_motion_lights_study", draft(), 2),
      before: { configSnapshot: null },
      after: {
        automation_id: "taxis_motion_lights_study",
        recipe: "motion_lights",
        area_id: "study",
        alias: "Study motion lights",
        use_blueprint: { path: bp.path, input: { light_target: [LAMP] } },
      },
    };
    const results = await t.apply([change(ID, draft()), recipe]);
    expect(results).toEqual([
      expect.objectContaining({ changeId: 2, ok: true }),
      expect.objectContaining({ changeId: 1, ok: false, message: expect.stringMatching(/couldn't read/) }),
    ]);
    expect(t.fake.writes().rest.map((w) => w.path)).toEqual(["/api/config/automation/config/taxis_motion_lights_study"]);
  });

  it("only counts an automation written in YAML", async () => {
    const t = setup();
    t.home.states.push({ entity_id: "automation.from_yaml", state: "on", attributes: { id: "from_yaml" } });
    t.home.states.push({ entity_id: "automation.odd_id", state: "on", attributes: { id: "an id with spaces" } });
    expect((await t.apply([change(ID, draft())]))[0].ok).toBe(true);
  });

  it("sends nothing without the settings that say which switches are Taxis's", async () => {
    const t = setup();
    expect((await t.apply([change(ID, draft())], { settings: undefined }))[0].ok).toBe(false);
    expect(t.fake.writes().rest).toEqual([]);
  });

  it("refuses a loop through a recipe waiting in the same Apply", async () => {
    const t = setup();
    const bp = blueprintForRecipe("motion_lights");
    const recipe: Change = {
      ...change("taxis_motion_lights_study", draft(), 2),
      after: {
        automation_id: "taxis_motion_lights_study",
        recipe: "motion_lights",
        area_id: "study",
        alias: "Study motion lights",
        use_blueprint: { path: bp.path, input: { occupied_entity: LAMP, light_target: [TRIGGER] } },
      },
    };
    // The recipe itself isn't applied here: only what waits is counted.
    const [result] = (await t.apply([recipe, change(ID, draft())])).filter((r) => r.changeId === 1);
    expect(result).toMatchObject({ ok: false, message: "This would start itself again, through: Study window, Study motion lights." });
  });

  it("warns about a loop that is switched off, and says what else it starts", async () => {
    const t = setup();
    t.install("back", {
      alias: "Back",
      triggers: [{ trigger: "state", entity_id: LAMP }],
      actions: [{ action: "light.turn_on", target: { entity_id: TRIGGER } }],
    });
    t.install("door", { alias: "Door", triggers: [{ trigger: "state", entity_id: LAMP }], actions: [] }, "on");
    const [result] = await t.apply([change(ID, draft())]);
    expect(result).toMatchObject({
      ok: true,
      message: "Automation saved and checked: it is off. What it switches also starts: Door.",
      details: ["It makes a loop once these are switched on: Back."],
    });
  });

  it("refuses two waiting drafts that start each other, and applies a third", async () => {
    const t = setup();
    addEntity(t.home, "light.draft_window");
    const when = (entityId: string) => [{ type: "state" as const, entityId, to: "on" }];
    const first = draft({ triggers: when("light.draft_window"), actions: [call("light.turn_on", "light.draft_other")] });
    const two = draft({ alias: "Back", triggers: when("light.draft_other"), actions: [call("light.turn_on", "light.draft_window")] });
    const third = "taxis_draft_1111111111111111";
    const results = await t.apply([change(ID, first), change(OTHER, two, 2), change(third, draft(), 3)]);
    expect(results.map((r) => r.ok)).toEqual([false, false, true]);
    expect(Object.keys(t.home.automations).filter((id) => id.startsWith("taxis_draft_"))).toEqual([third]);
  });

  it("completes a mixed Apply of a recipe, a button map and two drafts, one failing", async () => {
    const f = buttonFixture();
    f.raw.entities.push({ entity_id: TRIGGER, platform: "demo" });
    f.raw.states.push({ entity_id: TRIGGER, state: "off", attributes: {} });
    f.raw.areas.push({ area_id: "study", name: "Study" });
    const bp = blueprintForRecipe("motion_lights");
    const read = await f.read();
    const button = planButtonAssignment(read.inventory, assignment(read), []);
    const inner = f.ha.command;
    const ha = {
      ...f.ha,
      command: (async (type: string, payload?: Record<string, unknown>) => {
        const listed = buildMockRegistry();
        listed.blueprints = { ...listed.blueprints, [bp.path]: bp.yaml };
        return type === "blueprint/list" ? (handleMock(listed, type, payload ?? {}) as { result?: unknown }).result : inner(type, payload);
      }) as typeof inner,
    };
    const recipe: Change = {
      ...change("taxis_motion_lights_study", draft(), 2),
      before: { configSnapshot: null },
      after: {
        automation_id: "taxis_motion_lights_study",
        recipe: "motion_lights",
        area_id: "study",
        alias: "Study motion lights",
        use_blueprint: { path: bp.path, input: { light_target: ["light.bedroom_main"] } },
      },
    };
    const lamp = "light.bedroom_main";
    const results = await applyAutomationChanges(
      [
        change(ID, draft({ actions: [call("light.turn_on", "light.invented")] }), 3),
        recipe,
        { ...change(String(button.fields!.automation_id), draft(), 4), after: button.fields! },
        change(OTHER, draft({ actions: [call("light.turn_on", lamp)] }), 1),
      ],
      { ha, rest: f.rest, readFresh: f.readFresh, settings: SETTINGS, sleep: async () => {} },
    );
    expect(results.map((r) => [r.changeId, r.ok])).toEqual([
      [2, true],
      [4, true],
      [3, false],
      [1, true],
    ]);
  });

  it("follows a rename made in the same Apply, for a new draft and for Turn on", async () => {
    const t = setup();
    const old = draft({ alias: "Kept", actions: [call("light.turn_off", "light.draft_other")] });
    const stored = draftConfig(OTHER, old);
    t.install(OTHER, stored);
    const rename = (from: string, to: string, n: number): Change => ({
      id: n,
      kind: "entity",
      op: "update",
      targetId: from,
      scope: null,
      before: { new_entity_id: from },
      after: { new_entity_id: to },
      createdAt: "2026-01-01T00:00:00Z",
    });
    const { results } = await applyAll(
      [
        rename(LAMP, "light.renamed_lamp", 1),
        rename("light.draft_other", "light.renamed_other", 2),
        change(ID, draft(), 3),
        change(OTHER, { ...old, enabled: true, expected: hash(stored) }, 4),
      ],
      { ha: t.fake.ha, rest: t.fake.api, readFresh: t.fake.readFresh, settings: SETTINGS, sleep: async () => {} },
    );
    expect(results.map((r) => [r.changeId, r.ok, r.message])).toEqual([1, 2, 3, 4].map((n) => [n, true, expect.any(String)]));
    expect(t.home.automations[ID]).toMatchObject({ action: [{ target: { entity_id: "light.renamed_lamp" } }] });
    expect(t.home.automations[OTHER]).toMatchObject({ initial_state: true, action: [{ target: { entity_id: "light.renamed_other" } }] });
    expect(installedDraft(OTHER, t.home.automations[OTHER])?.kind).toBe("untouched");
  });

  it("keeps a draft untouched through a later rename, and Turn on then applies", async () => {
    const t = setup();
    const after = rewrite(draftConfig(ID, draft()), new Map([[LAMP, "light.renamed_lamp"]])).value;
    t.home.entities.find((e) => e.entity_id === LAMP)!.entity_id = "light.renamed_lamp";
    t.home.states.find((s) => s.entity_id === LAMP)!.entity_id = "light.renamed_lamp";
    t.install(ID, after);
    const found = installedDraft(ID, after);
    if (found?.kind !== "untouched") throw new Error("not untouched");
    expect((await t.apply([change(ID, { ...found.draft, enabled: true, expected: hash(after) })]))[0]).toMatchObject({ ok: true });
  });
});

describe("the house a draft is judged against", () => {
  // As Home Assistant sends it: the list of entities has no class fields.
  function house(covers: Awaited<ReturnType<typeof readCoverClasses>> = {}, parameters = EMPTY_PARAMETERS) {
    const state = (entity_id: string, attributes: Record<string, unknown> = {}) => ({ entity_id, state: "off", attributes });
    const states = [
      state("cover.study", { device_class: "blind" }),
      state("cover.hall", { device_class: "blind" }),
      state("cover.group", { device_class: "blind", entity_id: ["cover.study", "cover.hall"] }),
      state("light.a"),
      state("light.study_group", { entity_id: ["light.a"] }),
      state("climate.study", { hvac_modes: ["off", "heat"], min_temp: 7, max_temp: 30, supported_features: 1 }),
      state("input_boolean.my_away"),
      state("input_boolean.my_pause"),
    ];
    const raw = {
      config: {},
      floors: [],
      areas: [{ area_id: "study", name: "Study" }],
      devices: [],
      entities: states.map((s) => ({ entity_id: s.entity_id, platform: "demo" })),
      labels: [],
      categories: { automation: [], script: [], scene: [], helpers: [] },
      states,
    } as unknown as RawRegistry;
    const data: DraftData = {
      ...SETTINGS,
      parameters,
      raw,
      hierarchy: buildHierarchy(raw, ""),
      items: [
        {
          kind: "automation",
          id: "taxis_motion_lights_study",
          entityId: null,
          name: "A",
          urlPath: null,
          editable: true,
          yaml: false,
          config: { use_blueprint: { path: "taxis/motion_lights.yaml", input: { pause_switch: "input_boolean.my_pause" } } },
        },
      ],
      changes: [],
    };
    return draftHouse(data, ["cover.open_cover"], covers);
  }
  const open = (id: string) => draft({ actions: [call("cover.open_cover", id)] });
  const judge = async (id: string, entry: unknown) => {
    const command = vi.fn(async () => entry as never);
    const covers = await readCoverClasses({ command }, [open(id)]);
    expect(command).toHaveBeenCalledWith("config/entity_registry/get_entries", { entity_ids: [id] });
    const trigger = { triggers: [{ type: "time" as const, at: "07:00" }] };
    return draftContextError({ ...open(id), ...trigger }, house(covers));
  };
  const entry = (device_class: string | null, original_device_class: string | null) => ({ "cover.study": { device_class, original_device_class } });

  it("opens a cover only when the registry entry and the state both say it may", async () => {
    expect(await judge("cover.study", entry(null, "blind"))).toBeNull();
    expect(await judge("cover.study", entry("blind", null))).toBeNull();
    // A garage relabelled "blind" shows as a blind in its state.
    expect(await judge("cover.study", entry("blind", "garage"))).toMatch(/can only open/);
    expect(await judge("cover.study", entry(null, null))).toMatch(/can only open/);
    expect(await judge("cover.study", { "cover.study": null })).toMatch(/can only open/);
    expect(await judge("cover.study", {})).toMatch(/can only open/);
    // A class the entry leaves out is unread, not unset.
    expect(await judge("cover.study", { "cover.study": { original_device_class: "blind" } })).toMatch(/can only open/);
    expect(await judge("cover.study", { "cover.study": { device_class: "blind" } })).toMatch(/can only open/);
    expect(await judge("cover.group", { "cover.group": { device_class: null, original_device_class: "blind" } })).toMatch(/group of covers/);
    const failed = await readCoverClasses(
      {
        command: async () => {
          throw new Error("no");
        },
      },
      [open("cover.study")],
    );
    expect(failed).toEqual({});
  });

  it("has group members and a thermostat's limits from the attributes", () => {
    const built = house();
    expect(built.entities["cover.group"].members).toEqual(["cover.study", "cover.hall"]);
    expect(built.entities["light.study_group"].members).toEqual(["light.a"]);
    expect(built.entities["climate.study"]).toMatchObject({ hvacModes: ["off", "heat"], minTemp: 7, maxTemp: 30, supportedFeatures: 1 });
  });

  it("counts Taxis's helpers and every pause and mode switch, not its light groups", () => {
    const parameters = setParameter(EMPTY_PARAMETERS, { level: "house" }, "away_mode_entity", "input_boolean.my_away");
    const { taxisIds } = house({}, parameters);
    expect(taxisIds.has(runtimeIds(areaCodes(buildHierarchy(buildMockRegistry(), ""), DEFAULT_NAMING).study.code).switch)).toBe(true);
    expect(taxisIds.has("input_boolean.my_pause")).toBe(true);
    expect(taxisIds.has("input_boolean.my_away")).toBe(true);
    expect([...taxisIds].filter((id) => id.startsWith("light."))).toEqual([]);
  });
});

describe("a draft is no recipe", () => {
  const stored = draftConfig(ID, draft());

  it("is among the other controllers of a light, not the installed automations", async () => {
    const t = setup();
    t.install(ID, stored, "on");
    const installed = await readInstalled({ ha: t.fake.ha, rest: t.fake.api }, t.home as RawRegistry, [LAMP]);
    expect(installed.automations[ID]).toBeUndefined();
    expect(installed.controllers[LAMP]).toEqual([expect.objectContaining({ entityId: `automation.${ID}` })]);
    const item = { kind: "automation" as const, id: ID, entityId: `automation.${ID}`, name: "A", urlPath: null, editable: true, yaml: false, config: stored };
    expect(installedFrom(t.home.states, { items: [item] }, {}).automations).toEqual({});
  });
});

describe("through the app", () => {
  function app() {
    const t = setup();
    const { store, close } = testStore();
    const settings = settingsStore(store.db);
    const changes = changeStore(store.db);
    const server = createApp({
      mode: "dev",
      version: "test",
      target: { ok: true, target: { wsUrl: "ws://ha.test/api/websocket", restUrl: "http://ha.test/api", token: "mock-token", mode: "dev" } },
      ha: t.fake.ha,
      rest: t.fake.api,
      backup: async () => ({ ok: true, name: "test", slug: "test" }),
      db: store.db,
      settings,
      changes,
      history: applyHistory(store.db),
      saveSnapshot: () => {},
      clock: Date.now,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      webRoot: null,
    });
    const send = async (method: string, path: string, body: unknown, headers: Record<string, string> = {}) => {
      const res = await server.request(path, {
        method,
        headers: { "x-taxis-request": "1", "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    return { ...t, send, changes, close };
  }

  it("goes from the change list to Home Assistant through /api/apply", async () => {
    const t = app();
    try {
      expect((await t.send("POST", "/api/changes", { kind: "automation", op: "create", fields: fields(ID, draft()) })).status).toBe(200);
      const applied = await t.send("POST", "/api/apply", { allowWithoutBackup: true, version: t.changes.version() });
      expect(applied.body, JSON.stringify(applied.body)).toMatchObject({ ok: true, results: [{ ok: true }] });
      expect(t.state(ID)).toBe("off");
      expect(t.changes.list()).toEqual([]);
    } finally {
      t.close();
    }
  });

  it("lets an unrelated setting through when a draft's config can't be read", async () => {
    const t = app();
    try {
      t.home.states.push({ entity_id: `automation.${ID}`, state: "on", attributes: { id: ID } });
      expect((await t.send("PUT", "/api/settings/general", { reviewChangesBeforeApplying: false }, { "If-Match": "0" })).status).toBe(200);
      const request = { kind: "parameters", value: EMPTY_PARAMETERS, revision: "0", settingsRevision: "1" };
      const preview = await t.send("POST", "/api/direct-settings-preview", request);
      expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    } finally {
      t.close();
    }
  });
});

describe("what a refusal says", () => {
  it("names the automation that couldn't be read, or the list", async () => {
    const t = setup();
    t.install("flaky", { alias: "Flaky" });
    t.home.states.find((s) => s.attributes?.id === "flaky")!.attributes!.friendly_name = "Flaky one";
    t.fake.restStatus = (method, path) => (method === "GET" && path.endsWith("/flaky") ? 500 : null);
    expect((await t.apply([change(ID, draft())]))[0].message).toContain("couldn't read the automation “Flaky one”");
    const other = setup();
    other.fake.failRead.add("get_services");
    expect((await other.apply([change(ID, draft())]))[0].message).toContain("Home Assistant's list of actions");
  });

  it("says a draft saved as off is on in Home Assistant, not that it was saved", async () => {
    const t = setup();
    const stored = draftConfig(ID, draft());
    t.install(ID, stored, "on");
    const [result] = await t.apply([change(ID, draft({ expected: hash(stored) }))]);
    expect(result).toMatchObject({ ok: false, message: "Home Assistant has it on although it is saved as off. Use Turn off on the Describe tab." });
    expect(t.fake.writes().rest).toEqual([]);
  });

  it("says a recipe counts with every input when one is in the loop", async () => {
    const t = setup();
    t.install(
      "taxis_motion_lights_study",
      { alias: "Study motion", use_blueprint: { path: "taxis/motion_lights.yaml", input: { occupied_entity: LAMP, light_target: TRIGGER } } },
      "on",
    );
    expect((await t.apply([change(ID, draft())]))[0]).toMatchObject({
      message: expect.stringMatching(/start itself again/),
      details: [expect.stringContaining("light sensor included")],
    });
  });
});
