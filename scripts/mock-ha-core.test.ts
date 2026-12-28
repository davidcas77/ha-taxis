import { describe, expect, it } from "vitest";

import { buildMockRegistry, containsEntityId, handleMock, handleMockRest, mockEntitySubscription, withButtonDemo, withSmartDemo } from "./mock-ha-core.ts";
import { discoverButtons } from "../server/buttons/discovery.ts";
import { buildHierarchy, type RawConfigEntry } from "../server/model/hierarchy.ts";
import { diagnose } from "../shared/entity-diagnosis.ts";
import { planHelpers } from "../shared/helpers.ts";
import { EMPTY_INVENTORY } from "../shared/inventory.ts";
import { DEFAULT_NAMING } from "../shared/naming.ts";

type Home = ReturnType<typeof buildMockRegistry>;

function ok<T>(home: Home, type: string, p: Record<string, unknown> = {}): T {
  const reply = handleMock(home, type, p);
  if (!reply.success) throw new Error(reply.message);
  return reply.result as T;
}
const fails = (home: Home, type: string, p: Record<string, unknown>) => {
  const reply = handleMock(home, type, p);
  return reply.success ? null : reply.message;
};
const related = (id: string) => ok<Record<string, string[]>>(buildMockRegistry(), "search/related", { item_type: "entity", item_id: id });

describe("containsEntityId", () => {
  it("matches whole ids only", () => {
    expect(containsEntityId("light.a", "light.a")).toBe(true);
    expect(containsEntityId("{{ states.light.a.state }}", "light.a")).toBe(true);
    expect(containsEntityId("light.a_2", "light.a")).toBe(false);
    expect(containsEntityId("xlight.a", "light.a")).toBe(false);
    expect(containsEntityId("light_a", "light.a")).toBe(false); // the dot is literal
    expect(containsEntityId("a light.a, b", "light.a")).toBe(true);
  });

  it("looks through arrays, nested objects and object keys", () => {
    expect(containsEntityId({ x: [{ y: ["light.a"] }] }, "light.a")).toBe(true);
    expect(containsEntityId({ "light.a": "off" }, "light.a")).toBe(true);
    expect(containsEntityId({ x: 1, y: null, z: ["light.b"] }, "light.a")).toBe(false);
  });
});

describe("search/related", () => {
  it("finds automations (UI and YAML), scripts, scenes, groups and config entries", () => {
    expect(related("light.living_spots")).toEqual({
      automation: ["automation.lights_on_at_sunset", "automation.hall_night_light"],
      scene: ["scene.evening"],
      group: ["light.living_all", "light.downstairs"],
      config_entry: ["01JHELPERDOWNSTAIRS"],
    });
    expect(related("light.living_lamp")).toEqual({
      automation: ["automation.lights_on_at_sunset"],
      script: ["script.movie_time"],
      scene: ["scene.evening"],
      group: ["light.living_all", "group.all_lamps"],
    });
  });

  it("finds ids in templates, string targets and triggers", () => {
    expect(related("binary_sensor.living_presence")).toEqual({ automation: ["automation.lights_on_at_sunset"] });
    expect(related("light.kitchen_main").automation).toEqual(["automation.kitchen_motion_light"]);
    expect(related("media_player.living_tv")).toEqual({ script: ["script.movie_time"] });
  });

  it("returns no keys for an unreferenced entity", () => {
    expect(related("light.desk")).toEqual({});
  });
});

describe("renaming an entity", () => {
  const configs = (h: Home) => structuredClone({ a: h.automations, y: h.yamlAutomations, s: h.scripts, sc: h.scenes, d: h.dashboards, c: h.configEntries });

  it("renames the registry entry and state, and leaves every config alone", () => {
    const home = buildMockRegistry();
    const before = configs(home);
    const groupState = structuredClone(home.states.find((s) => s.entity_id === "light.downstairs"));
    ok(home, "config/entity_registry/update", { entity_id: "light.living_spots", new_entity_id: "light.living_ceiling" });
    expect(home.entities.some((e) => e.entity_id === "light.living_ceiling")).toBe(true);
    expect(home.entities.some((e) => e.entity_id === "light.living_spots")).toBe(false);
    expect(home.states.some((s) => s.entity_id === "light.living_ceiling")).toBe(true);
    expect(home.states.some((s) => s.entity_id === "light.living_spots")).toBe(false);
    expect(configs(home)).toEqual(before);
    expect(home.states.find((s) => s.entity_id === "light.downstairs")).toEqual(groupState);
  });

  it("keeps the area's temperature entity on the old id", () => {
    const home = buildMockRegistry();
    ok(home, "config/entity_registry/update", { entity_id: "sensor.living_temperature", new_entity_id: "sensor.living_temp" });
    expect(home.areas.find((a) => a.area_id === "living_room")!.temperature_entity_id).toBe("sensor.living_temperature");
  });

  it("refuses invalid, cross-domain and taken ids, changing nothing", () => {
    const home = buildMockRegistry();
    expect(fails(home, "config/entity_registry/update", { entity_id: "light.desk", new_entity_id: "Light.Desk", name: "X" })).toBeTruthy();
    expect(fails(home, "config/entity_registry/update", { entity_id: "light.desk", new_entity_id: "switch.desk" })).toMatch(/same domain/);
    expect(fails(home, "config/entity_registry/update", { entity_id: "light.desk", new_entity_id: "light.living_lamp" })).toBe(
      "Entity with this ID is already registered",
    );
    expect(home.entities.find((e) => e.entity_id === "light.desk")!.name).toBeUndefined();
  });

  it("can rename and edit other fields in one call", () => {
    const home = buildMockRegistry();
    const res = ok<{ entity_entry: { entity_id: string; name: string } }>(home, "config/entity_registry/update", {
      entity_id: "light.desk",
      new_entity_id: "light.study_desk",
      name: "Study desk",
    });
    expect(res.entity_entry).toMatchObject({ entity_id: "light.study_desk", name: "Study desk" });
    expect(home.states.find((s) => s.entity_id === "light.study_desk")!.attributes?.friendly_name).toBe("Study desk");
  });
});

describe("REST config API", () => {
  const get = (home: Home, path: string) => handleMockRest(home, "GET", path, undefined);

  it("gets a clone of a config, 404 for unknown and YAML ones", () => {
    const home = buildMockRegistry();
    const res = get(home, "/api/config/automation/config/1700000000002");
    expect(res.status).toBe(200);
    (res.body as { alias: string }).alias = "changed";
    expect(home.automations["1700000000002"].alias).toBe("Kitchen motion light");
    expect(get(home, "/api/config/automation/config/hall_night")).toEqual({ status: 404, body: { message: "Resource not found" } });
    expect(get(home, "/api/config/automation/config/nope").status).toBe(404);
    expect(get(home, "/api/config/script/config/movie_time").status).toBe(200);
    expect(get(home, "/api/config/scene/config/1700000000100").status).toBe(200);
  });

  it("stores a posted config and updates the state's name", () => {
    const home = buildMockRegistry();
    const config = { id: "1700000000001", alias: "Sunset lights", actions: [] };
    expect(handleMockRest(home, "POST", "/api/config/automation/config/1700000000001", config)).toEqual({ status: 200, body: { result: "ok" } });
    expect(get(home, "/api/config/automation/config/1700000000001").body).toEqual(config);
    expect(home.states.find((s) => s.entity_id === "automation.lights_on_at_sunset")!.attributes?.friendly_name).toBe("Sunset lights");
    handleMockRest(home, "POST", "/api/config/script/config/movie_time", { alias: "Film night", sequence: [] });
    expect(home.states.find((s) => s.entity_id === "script.movie_time")!.attributes?.friendly_name).toBe("Film night");
  });

  it("answers 400 for a malformed body, 404 for unknown ids and paths, 405 for other methods", () => {
    const home = buildMockRegistry();
    expect(handleMockRest(home, "POST", "/api/config/automation/config/1700000000001", "nope")).toEqual({
      status: 400,
      body: { message: "Message malformed" },
    });
    expect(handleMockRest(home, "POST", "/api/config/script/config/unknown", {}).status).toBe(404);
    expect(handleMockRest(home, "POST", "/api/config/automation/config/hall_night", {}).status).toBe(404);
    expect(get(home, "/api/states").status).toBe(404);
    expect(handleMockRest(home, "DELETE", "/api/config/automation/config/1700000000001", undefined).status).toBe(405);
    expect(home.automations["1700000000001"].alias).toBe("Lights on at sunset");
  });
});

describe("lovelace", () => {
  it("lists every dashboard but the default", () => {
    const list = ok<{ id: string; url_path: string; mode: string; title: string }[]>(buildMockRegistry(), "lovelace/dashboards/list");
    expect(list.map((d) => d.url_path)).toEqual(["dashboard-kitchen", "dashboard-wall", "dashboard-auto"]);
    expect(list[1]).toMatchObject({ mode: "yaml", title: "Wall panel" });
  });

  it("reads configs and refuses missing ones", () => {
    const home = buildMockRegistry();
    expect(ok<{ views: unknown[] }>(home, "lovelace/config", { url_path: null }).views).toHaveLength(1);
    expect(fails(home, "lovelace/config", { url_path: "dashboard-auto" })).toBe("No config found.");
    expect(fails(home, "lovelace/config", { url_path: "nope" })).toBeTruthy();
  });

  it("says whether a dashboard is stored or YAML; no url_path means the default one", () => {
    const home = buildMockRegistry();
    expect(ok(home, "lovelace/info")).toEqual({ mode: "storage" });
    expect(ok(home, "lovelace/info", { url_path: null })).toEqual({ mode: "storage" });
    expect(ok(home, "lovelace/info", { url_path: "dashboard-wall" })).toEqual({ mode: "yaml" });
    expect(fails(home, "lovelace/info", { url_path: "nope" })).toBeTruthy();
    home.dashboards[0].mode = "yaml";
    expect(ok(home, "lovelace/info")).toEqual({ mode: "yaml" });
  });

  it("keys a script's config by the registry unique_id, which a rename does not change", () => {
    const home = buildMockRegistry();
    expect(home.entities.find((e) => e.entity_id === "script.movie_time")).toMatchObject({ unique_id: "movie_time" });
    ok(home, "config/entity_registry/update", { entity_id: "script.movie_time", new_entity_id: "script.film" });
    expect(home.entities.find((e) => e.entity_id === "script.film")).toMatchObject({ unique_id: "movie_time" });
    expect(handleMockRest(home, "GET", "/api/config/script/config/movie_time", undefined).status).toBe(200);
    expect(handleMockRest(home, "GET", "/api/config/script/config/film", undefined).status).toBe(404);
    // search/related names the script by its new entity id.
    expect(ok<Record<string, string[]>>(home, "search/related", { item_type: "entity", item_id: "light.living_lamp" }).script).toEqual(["script.film"]);
    handleMockRest(home, "POST", "/api/config/script/config/movie_time", { alias: "Film night", sequence: [] });
    expect(home.states.find((s) => s.entity_id === "script.film")!.attributes?.friendly_name).toBe("Film night");
  });

  it("saves a clone to a storage dashboard and refuses YAML mode", () => {
    const home = buildMockRegistry();
    const config = { views: [{ title: "New" }] };
    expect(ok(home, "lovelace/config/save", { url_path: "dashboard-auto", config })).toBeNull();
    config.views[0].title = "mutated";
    expect(ok<typeof config>(home, "lovelace/config", { url_path: "dashboard-auto" }).views[0].title).toBe("New");
    expect(fails(home, "lovelace/config/save", { url_path: "dashboard-wall", config })).toBe("Dashboard is in YAML mode, can't save.");
    expect(fails(home, "lovelace/config/save", { url_path: "nope", config })).toBeTruthy();
  });
});

describe("config flows", () => {
  const FLOW = "/api/config/config_entries/flow";
  const OPTIONS = "/api/config/config_entries/options/flow";
  const post = (home: Home, path: string, body: unknown) => handleMockRest(home, "POST", path, body);
  const answer = (r: ReturnType<typeof handleMockRest>) => r.body as Record<string, unknown> & { flow_id: string; result: { entry_id: string } };

  it("walks the group flow: a menu, the form of the chosen type, then an entry and its entity", () => {
    const home = buildMockRegistry();
    const menu = answer(post(home, FLOW, { handler: "group", show_advanced_options: false }));
    expect(menu).toMatchObject({ type: "menu", handler: "group" });
    expect(menu.flow_id).toMatch(/^[0-9a-f]{32}$/);
    expect(menu.menu_options).toContain("binary_sensor");
    const form = post(home, `${FLOW}/${menu.flow_id}`, { next_step_id: "binary_sensor" });
    expect(form.body).toMatchObject({ type: "form", step_id: "binary_sensor" });
    const done = answer(
      post(home, `${FLOW}/${menu.flow_id}`, { name: "Kitchen motions", entities: ["binary_sensor.kitchen_motion"], hide_members: false, all: false }),
    );
    expect(done).toMatchObject({ type: "create_entry", title: "Kitchen motions" });
    expect(done.result.entry_id).toMatch(/^[0-9A-Z]{26}$/);
    expect(home.entities.find((e) => e.entity_id === "binary_sensor.kitchen_motions")).toMatchObject({
      platform: "group",
      config_entry_id: done.result.entry_id,
    });
    expect(home.states.find((s) => s.entity_id === "binary_sensor.kitchen_motions")).toMatchObject({
      state: "off",
      attributes: { friendly_name: "Kitchen motions", entity_id: ["binary_sensor.kitchen_motion"] },
    });
    // The flow is over.
    expect(post(home, `${FLOW}/${menu.flow_id}`, {}).status).toBe(404);
  });

  it("derives the entity id from the name, and numbers it when it's taken", () => {
    const home = buildMockRegistry();
    const make = () => {
      const menu = answer(post(home, FLOW, { handler: "group" }));
      post(home, `${FLOW}/${menu.flow_id}`, { next_step_id: "light" });
      return answer(post(home, `${FLOW}/${menu.flow_id}`, { name: "Desk Lights", entities: ["light.desk"], hide_members: false, all: false }));
    };
    make();
    make();
    expect(home.entities.map((e) => e.entity_id)).toEqual(expect.arrayContaining(["light.desk_lights", "light.desk_lights_2"]));
  });

  it("makes a min/max sensor that reports the mean, not its members", () => {
    const home = buildMockRegistry();
    const start = answer(post(home, FLOW, { handler: "min_max" }));
    expect(start).toMatchObject({ type: "form", step_id: "user" });
    const done = answer(
      post(home, `${FLOW}/${start.flow_id}`, {
        name: "Living mean",
        entity_ids: ["sensor.living_temperature", "sensor.living_window_temperature"],
        type: "mean",
        round_digits: 1,
      }),
    );
    expect(done.type).toBe("create_entry");
    const state = home.states.find((s) => s.entity_id === "sensor.living_mean")!;
    expect(state.state).toBe("20.8");
    expect(state.attributes).toMatchObject({ device_class: "temperature", unit_of_measurement: "°C" });
    expect(state.attributes?.entity_id).toBeUndefined();
    expect(home.entities.find((e) => e.entity_id === "sensor.living_mean")).toMatchObject({ platform: "min_max" });
  });

  it("changes a group's members through its options flow, and keeps the other options", () => {
    const home = buildMockRegistry();
    const start = answer(post(home, OPTIONS, { handler: "01JHELPERGARAGEALL" }));
    expect(start).toMatchObject({ type: "form", step_id: "init" });
    const schema = start.data_schema as { name: string; description?: { suggested_value?: unknown } }[];
    expect(schema.map((f) => f.name)).toEqual(["entities", "hide_members", "all"]);
    expect(schema[0].description?.suggested_value).toEqual(["light.garage_ceiling"]);
    const done = post(home, `${OPTIONS}/${start.flow_id}`, { entities: ["light.garage_ceiling", "light.garage_bench"], hide_members: true, all: false });
    expect(done.body).toMatchObject({ type: "create_entry" });
    expect(home.states.find((s) => s.entity_id === "light.garage_all")?.attributes?.entity_id).toEqual(["light.garage_ceiling", "light.garage_bench"]);
    expect(home.configEntries.find((e) => e.entry_id === "01JHELPERGARAGEALL")).toMatchObject({ hide_members: true });
    // Asked again, the form shows what is now.
    const again = answer(post(home, OPTIONS, { handler: "01JHELPERGARAGEALL" }));
    expect(
      (again.data_schema as { name: string; description?: { suggested_value?: unknown } }[]).find((f) => f.name === "hide_members")?.description
        ?.suggested_value,
    ).toBe(true);
  });

  it("answers an unknown handler, entry or flow with 404, and anything but POST with 405", () => {
    const home = buildMockRegistry();
    expect(post(home, FLOW, { handler: "mqtt" }).status).toBe(404);
    expect(post(home, OPTIONS, { handler: "NOSUCHENTRY123" }).status).toBe(404);
    expect(post(home, `${FLOW}/00000000000000000000000000000000`, {}).status).toBe(404);
    expect(post(home, FLOW, {}).status).toBe(400);
    expect(handleMockRest(home, "GET", FLOW, undefined).status).toBe(405);
    expect(handleMockRest(home, "DELETE", `${FLOW}/abc`, undefined).status).toBe(405);
  });

  it("asks again, with an error, for a form without a name or members", () => {
    const home = buildMockRegistry();
    const menu = answer(post(home, FLOW, { handler: "group" }));
    post(home, `${FLOW}/${menu.flow_id}`, { next_step_id: "light" });
    expect(post(home, `${FLOW}/${menu.flow_id}`, { name: "", entities: ["light.desk"] }).body).toMatchObject({
      type: "form",
      errors: { name: "name_required" },
    });
    expect(post(home, `${FLOW}/${menu.flow_id}`, { name: "X", entities: [] }).body).toMatchObject({ type: "form", errors: { entities: "entities_required" } });
  });
});

describe("pointing an area at a sensor, and placing a new entity", () => {
  it("sets an area's temperature and humidity sensor", () => {
    const home = buildMockRegistry();
    ok(home, "config/area_registry/update", { area_id: "study", temperature_entity_id: "sensor.study_climate_temperature", humidity_entity_id: null });
    expect(home.areas.find((a) => a.area_id === "study")).toMatchObject({
      temperature_entity_id: "sensor.study_climate_temperature",
      humidity_entity_id: null,
    });
  });

  it("renames an entity and gives it an area in one update", () => {
    const home = buildMockRegistry();
    ok(home, "config/entity_registry/update", { entity_id: "light.hall_lights", new_entity_id: "light.hall_all", area_id: "study" });
    expect(home.entities.find((e) => e.entity_id === "light.hall_all")).toMatchObject({ area_id: "study", platform: "group" });
  });
});

describe("what recipes need from Home Assistant", () => {
  const post = (home: Home, path: string, body: unknown) => handleMockRest(home, "POST", path, body);
  const header = 'blueprint:\n  name: Test\n  domain: automation\n  description: "A test. Taxis blueprint version 3."\n  input: {}\n';

  it("saves a blueprint, lists it with its metadata, and refuses to overwrite without allow_override", () => {
    const home = buildMockRegistry();
    expect(ok(home, "blueprint/list", { domain: "automation" })).toEqual({});
    ok(home, "blueprint/save", { domain: "automation", path: "taxis/x.yaml", yaml: header, allow_override: true });
    expect(ok(home, "blueprint/list", { domain: "automation" })).toEqual({
      "taxis/x.yaml": { metadata: { name: "Test", domain: "automation", description: "A test. Taxis blueprint version 3." } },
    });
    expect(fails(home, "blueprint/save", { domain: "automation", path: "taxis/x.yaml", yaml: header })).toBe("File already exists");
    expect(ok(home, "blueprint/save", { domain: "automation", path: "taxis/x.yaml", yaml: header.replace("3", "4"), allow_override: true })).toEqual({});
    expect(home.blueprints["taxis/x.yaml"]).toContain("version 4");
    expect(fails(home, "blueprint/save", { domain: "scene", path: "taxis/x.yaml", yaml: header })).not.toBeNull();
    expect(fails(home, "blueprint/save", { domain: "automation", path: "../x.yaml", yaml: header })).toBe("Invalid path");
    expect(fails(home, "blueprint/save", { domain: "automation", path: "taxis/y.yaml", yaml: "nope" })).toMatch(/Invalid blueprint/);
    expect(fails(home, "blueprint/list", { domain: "scene" })).not.toBeNull();
  });

  it("keeps script blueprints apart from automation blueprints", () => {
    const home = buildMockRegistry();
    const script = header.replace("domain: automation", "domain: script");
    expect(ok(home, "blueprint/list", { domain: "script" })).toEqual({});
    ok(home, "blueprint/save", { domain: "script", path: "taxis/announce.yaml", yaml: script });
    expect(ok(home, "blueprint/list", { domain: "script" })).toEqual({
      "taxis/announce.yaml": { metadata: { name: "Test", domain: "script", description: "A test. Taxis blueprint version 3." } },
    });
    expect(ok(home, "blueprint/list", { domain: "automation" })).toEqual({});
    expect(home.scriptBlueprints["taxis/announce.yaml"]).toBe(script);
    expect(fails(home, "blueprint/save", { domain: "script", path: "taxis/announce.yaml", yaml: script })).toBe("File already exists");
  });

  it("makes a script from a blueprint when it is posted, and only then (a script with a body of its own still answers 404)", () => {
    const home = buildMockRegistry();
    const body = { alias: "Announce (Taxis)", description: "", use_blueprint: { path: "taxis/announce.yaml", input: {} } };
    expect(post(home, "/api/config/script/config/taxis_announce", {}).status).toBe(404);
    // The blueprint isn't there: the script can't load.
    expect(post(home, "/api/config/script/config/taxis_announce", body).status).toBe(200);
    expect(home.entities.find((e) => e.entity_id === "script.taxis_announce")).toMatchObject({ platform: "script", unique_id: "taxis_announce" });
    expect(home.states.find((s) => s.entity_id === "script.taxis_announce")).toMatchObject({
      state: "unavailable",
      attributes: { friendly_name: "Announce (Taxis)" },
    });
    ok(home, "blueprint/save", {
      domain: "script",
      path: "taxis/announce.yaml",
      yaml: header.replace("domain: automation", "domain: script"),
      allow_override: true,
    });
    expect(post(home, "/api/config/script/config/taxis_announce", body).status).toBe(200);
    expect(home.states.find((s) => s.entity_id === "script.taxis_announce")!.state).toBe("off");
    expect(handleMockRest(home, "GET", "/api/config/script/config/taxis_announce", undefined)).toMatchObject({ status: 200, body });
  });

  it("creates a timer and a toggle the way storage helpers appear, and updates a timer's duration", () => {
    const home = buildMockRegistry();
    const timer = ok<{ id: string; duration: string }>(home, "timer/create", { name: "Study hold", duration: "00:05:00", restore: true });
    expect(timer).toMatchObject({ id: "study_hold", duration: "00:05:00" });
    expect(home.entities.find((e) => e.entity_id === "timer.study_hold")).toMatchObject({ platform: "timer", unique_id: "study_hold" });
    expect(home.states.find((s) => s.entity_id === "timer.study_hold")).toMatchObject({ state: "idle", attributes: { duration: "0:05:00", restore: true } });
    ok(home, "timer/update", { timer_id: "study_hold", duration: "00:08:00" });
    expect(home.states.find((s) => s.entity_id === "timer.study_hold")!.attributes).toMatchObject({ duration: "0:08:00" });
    expect(fails(home, "timer/update", { timer_id: "nope", duration: "00:08:00" })).toBe("Unable to find timer");
    expect(fails(home, "timer/create", { name: "x", duration: "five" })).toBe("Invalid duration");
    // A second timer of the same name gets another id.
    expect(ok<{ id: string }>(home, "timer/create", { name: "Study hold", duration: "00:05:00" }).id).toBe("study_hold_2");

    ok(home, "input_boolean/create", { name: "Study automations paused", icon: "mdi:pause-circle-outline", initial: true });
    expect(home.states.find((s) => s.entity_id === "input_boolean.study_automations_paused")).toMatchObject({
      state: "on",
      attributes: { icon: "mdi:pause-circle-outline" },
    });
    ok(home, "input_boolean/create", { name: "Other", icon: "mdi:robot" });
    expect(home.states.find((s) => s.entity_id === "input_boolean.other")!.state).toBe("off");
    expect(fails(home, "input_boolean/create", { name: " " })).toBe("name is required");
  });

  it("creates and updates a schedule the way storage helpers appear, and refuses what Home Assistant would", () => {
    const home = buildMockRegistry();
    const days = {
      monday: [
        { from: "06:30:00", to: "08:30:00" },
        { from: "17:00:00", to: "23:00:00" },
      ],
      saturday: [{ from: "08:00:00", to: "23:00:00" }],
    };
    const made = ok<Record<string, unknown>>(home, "schedule/create", { name: "Study climate", ...days });
    // The answer is the schedule as stored: all seven days.
    expect(made).toEqual({ id: "study_climate", name: "Study climate", ...days, tuesday: [], wednesday: [], thursday: [], friday: [], sunday: [] });
    expect(home.entities.find((e) => e.entity_id === "schedule.study_climate")).toMatchObject({
      platform: "schedule",
      unique_id: "study_climate",
      original_name: "Study climate",
    });
    expect(home.states.find((s) => s.entity_id === "schedule.study_climate")).toMatchObject({
      state: "off",
      attributes: { friendly_name: "Study climate", editable: true },
    });
    expect(home.schedules.study_climate).toEqual(made);

    const updated = ok<Record<string, unknown>>(home, "schedule/update", {
      schedule_id: "study_climate",
      name: "Study climate",
      tuesday: [{ from: "09:00:00", to: "10:00:00" }],
    });
    expect(updated).toMatchObject({ id: "study_climate", tuesday: [{ from: "09:00:00", to: "10:00:00" }], monday: [], saturday: [] });
    expect(home.schedules.study_climate).toEqual(updated);
    expect(fails(home, "schedule/update", { schedule_id: "nope", name: "x" })).toBe("Unable to find schedule");

    expect(fails(home, "schedule/create", { name: " " })).toBe("name is required");
    expect(fails(home, "schedule/create", { name: "x", monday: [{ from: "09:00:00", to: "08:00:00" }] })).toMatch(/from 09:00:00 is after 08:00:00/);
    expect(
      fails(home, "schedule/create", {
        name: "x",
        monday: [
          { from: "08:00:00", to: "10:00:00" },
          { from: "09:00:00", to: "11:00:00" },
        ],
      }),
    ).toBe("Overlapping time ranges");
    expect(fails(home, "schedule/create", { name: "x", monday: [{ from: "8:00", to: "9:00" }] })).toMatch(/Invalid time/);
    expect(fails(home, "schedule/create", { name: "x", monday: "all day" })).toMatch(/must be a list/);
    // A second schedule of the same name gets another id.
    expect(ok<{ id: string }>(home, "schedule/create", { name: "Study climate" }).id).toBe("study_climate_2");
  });

  it("walks the template flow to a binary sensor whose state follows its timer", () => {
    const home = buildMockRegistry();
    ok(home, "timer/create", { name: "Study hold", duration: "00:05:00" });
    const FLOW = "/api/config/config_entries/flow";
    const menu = post(home, FLOW, { handler: "template" }).body as { flow_id: string; menu_options: string[] };
    expect(menu.menu_options).toContain("binary_sensor");
    expect(post(home, `${FLOW}/${menu.flow_id}`, { next_step_id: "sensor" }).status).toBe(400);
    expect(post(home, `${FLOW}/${menu.flow_id}`, { next_step_id: "binary_sensor" }).body).toMatchObject({ type: "form", step_id: "binary_sensor" });
    const done = post(home, `${FLOW}/${menu.flow_id}`, {
      name: "Study occupied",
      state: "{{ is_state('timer.study_hold','active') }}",
      device_class: "occupancy",
    }).body as { type: string; result: { entry_id: string } };
    expect(done.type).toBe("create_entry");
    expect(home.entities.find((e) => e.entity_id === "binary_sensor.study_occupied")).toMatchObject({
      platform: "template",
      config_entry_id: done.result.entry_id,
    });
    expect(home.states.find((s) => s.entity_id === "binary_sensor.study_occupied")).toMatchObject({ state: "off", attributes: { device_class: "occupancy" } });
  });

  it("creates an automation on POST to a new id, and one made from a missing blueprint is unavailable until it exists", () => {
    const home = buildMockRegistry();
    const config = { id: "taxis_occupancy_study", alias: "Study – Occupancy (Taxis)", use_blueprint: { path: "taxis/occupancy.yaml", input: {} } };
    expect(handleMockRest(home, "POST", "/api/config/automation/config/taxis_occupancy_study", config).status).toBe(200);
    expect(handleMockRest(home, "GET", "/api/config/automation/config/taxis_occupancy_study", undefined).body).toEqual(config);
    const state = () => home.states.find((s) => (s.attributes as { id?: string }).id === "taxis_occupancy_study")!;
    expect(state()).toMatchObject({ entity_id: "automation.study_occupancy_taxis", state: "unavailable" });
    ok(home, "blueprint/save", { domain: "automation", path: "taxis/occupancy.yaml", yaml: header, allow_override: true });
    expect(state().state).toBe("on");
    // Posting again replaces it and doesn't make a second entity.
    handleMockRest(home, "POST", "/api/config/automation/config/taxis_occupancy_study", { ...config, alias: "Study again" });
    expect(home.states.filter((s) => (s.attributes as { id?: string }).id === "taxis_occupancy_study")).toHaveLength(1);
    expect(state().attributes).toMatchObject({ friendly_name: "Study again" });
    // A YAML automation, and a malformed body, are still refused.
    expect(handleMockRest(home, "POST", "/api/config/automation/config/hall_night", config).status).toBe(404);
    expect(handleMockRest(home, "POST", "/api/config/automation/config/another", "x").status).toBe(400);
  });
});

describe("the derivative flow", () => {
  const post = (home: Home, path: string, body: unknown) => handleMockRest(home, "POST", path, body);
  const start = (home: Home) =>
    post(home, "/api/config/config_entries/flow", { handler: "derivative" }).body as { flow_id: string; type: string; data_schema: { name: string }[] };
  const form = { name: "Study humidity rate", source: "sensor.living_humidity", round: 3, unit_time: "s", time_window: { hours: 0, minutes: 2, seconds: 0 } };

  it("makes a sensor that derives from another, in its unit per second", () => {
    const home = buildMockRegistry();
    const first = start(home);
    expect(first.type).toBe("form");
    expect(first.data_schema.map((f) => f.name)).toEqual(["name", "source", "round", "unit_prefix", "unit_time", "time_window"]);
    const done = post(home, `/api/config/config_entries/flow/${first.flow_id}`, form).body as { type: string; result: { entry_id: string; domain: string } };
    expect(done).toMatchObject({ type: "create_entry", result: { domain: "derivative" } });
    expect(home.entities.find((e) => e.config_entry_id === done.result.entry_id)).toMatchObject({
      entity_id: "sensor.study_humidity_rate",
      platform: "derivative",
    });
    expect(home.states.find((s) => s.entity_id === "sensor.study_humidity_rate")).toMatchObject({
      attributes: { source: "sensor.living_humidity", unit_of_measurement: "%/s" },
    });
    expect(home.configEntries.find((e) => e.entry_id === done.result.entry_id)).toMatchObject({ domain: "derivative", entities: ["sensor.living_humidity"] });
  });

  it("refuses a source that isn't there, a bad unit of time and a window that isn't a duration, like the dialog", () => {
    for (const [change, error] of [
      [{ source: "sensor.nope" }, "source"],
      [{ source: undefined }, "source"],
      [{ unit_time: "weeks" }, "unit_time"],
      [{ time_window: "2 minutes" }, "time_window"],
      [{ time_window: [] }, "time_window"],
    ] as const) {
      const home = buildMockRegistry();
      const first = start(home);
      const reply = post(home, `/api/config/config_entries/flow/${first.flow_id}`, { ...form, ...change }).body as {
        type: string;
        errors: Record<string, string>;
      };
      expect(reply.type, JSON.stringify(change)).toBe("form");
      expect(Object.keys(reply.errors), JSON.stringify(change)).toEqual([error]);
      expect(home.entities.some((e) => e.platform === "derivative")).toBe(false);
    }
    expect(post(buildMockRegistry(), "/api/config/config_entries/flow", { handler: "threshold" }).status).toBe(404);
  });
});

describe("the smart demo house", () => {
  it("adds a bathroom, a garden, a laundry and a text-to-speech entity to the others, without disturbing them", () => {
    const base = buildMockRegistry();
    const demo = withSmartDemo(buildMockRegistry());
    for (const area of ["bathroom", "garden", "laundry"])
      expect(
        demo.areas.some((a) => a.area_id === area),
        area,
      ).toBe(true);
    // Everything of the plain house is still there, unchanged.
    for (const a of base.areas) expect(demo.areas.find((x) => x.area_id === a.area_id)).toEqual(a);
    for (const e of base.entities) expect(demo.entities.find((x) => x.entity_id === e.entity_id)).toEqual(e);
    const has = (id: string) => demo.states.some((s) => s.entity_id === id);
    for (const id of [
      "fan.bathroom_extractor",
      "sensor.bathroom_hygro_humidity",
      "light.garden_path",
      "person.alex",
      "person.sam",
      "sensor.washer_power",
      "sensor.dryer_power",
      "binary_sensor.laundry_door",
      "media_player.laundry_speaker",
      "tts.home_assistant_cloud",
    ])
      expect(has(id), id).toBe(true);
    // The camera's motion sensor sits on the camera's device.
    expect(demo.entities.find((e) => e.entity_id === "binary_sensor.garden_camera_motion")!.device_id).toBe(
      demo.entities.find((e) => e.entity_id === "camera.garden")!.device_id,
    );
    // No entity id twice.
    const ids = demo.entities.map((e) => e.entity_id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("the demo house explains what does not work", () => {
  const home = withSmartDemo(buildMockRegistry());
  const raw = () => ({ ...home, integrations: ok<RawConfigEntry[]>(home, "config_entries/get") });
  const h = buildHierarchy(raw(), "now");
  const now = Date.now();
  const why = (id: string) => diagnose(h.entities[id], { h, now });

  it("lists the integrations, the helpers set up in the UI and the one that fails, with no settings", () => {
    const entries = ok<Record<string, unknown>[]>(home, "config_entries/get");
    expect(entries.find((e) => e.entry_id === "01JBROKENBRIDGE")).toMatchObject({
      domain: "mqtt",
      title: "Cellar MQTT bridge",
      state: "setup_retry",
      reason: "Connection refused",
    });
    expect(entries.find((e) => e.entry_id === "01JHELPERDOWNSTAIRS")).toMatchObject({ domain: "group", state: "loaded" });
    for (const e of entries)
      expect(
        Object.keys(e).every((k) => ["entry_id", "domain", "title", "state", "source", "disabled_by", "reason"].includes(k)),
        String(e.entry_id),
      ).toBe(true);
  });

  it("has a disabled entity, a leftover, an entity of an integration that fails, an offline device and a flat battery", () => {
    expect(why("sensor.zigbee_hub_linkquality")).toMatchObject({ rule: "disabled", reason: "Disabled by the integration" });
    expect(why("sensor.old_porch_power")?.rule).toBe("orphan");
    expect(why("sensor.cellar_bridge_temperature")).toMatchObject({
      rule: "integration",
      reason: "Integration “Cellar MQTT bridge” is not reachable and keeps retrying: Connection refused",
    });
    expect(why("sensor.loft_temperature")?.rule).toBe("device-offline");
    expect(why("sensor.loft_humidity")?.rule).toBe("device-offline");
    expect(why("binary_sensor.cellar_leak")).toMatchObject({ rule: "battery", reason: "Battery at 4%" });
    expect(why("light.living_lamp")).toBeNull();
  });

  it("has groups with members that are gone, one of which reports no members because it is unavailable", () => {
    expect(why("light.loft_all")).toMatchObject({ rule: "group", reason: "Its member light.loft_old_lamp doesn't exist" });
    expect(why("light.balcony_open")).toMatchObject({ rule: "group", reason: "Its members light.balcony_open_a, light.balcony_open_b don't exist" });
    expect(h.entities["light.balcony_all"].members).toEqual([]);
    expect(why("light.balcony_all")?.reason).toMatch(/probably all gone/);
  });

  it("proposes the Loft's own group the lights the area counts, taking out the one that is gone", () => {
    const row = planHelpers(h, EMPTY_INVENTORY, { ...DEFAULT_NAMING }).find((r) => r.canonicalId === "light.loft_all");
    expect(row).toMatchObject({ status: "update-members", added: [], removed: ["light.loft_old_lamp"], missing: ["light.loft_old_lamp"] });
  });
});

describe("button demo", () => {
  const home = withButtonDemo(buildMockRegistry());
  const ha = { command: async <T>(type: string, p?: Record<string, unknown>) => ok<T>(home, type, p ?? {}) };
  const rest = {
    get: async (kind: string, id: string) => handleMockRest(home, "GET", `/api/config/${kind}/config/${id}`, undefined).body as Record<string, unknown>,
  };
  const read = () => discoverButtons(ha, rest as never, home, buildHierarchy(home, "now"));
  const matchesOf = (
    control: {
      gestures: { key: string; gesture: string; eventType?: string; eventEntity?: string; enumSensor?: string }[];
      existing: Record<string, { id: string; match: string }[]>;
    },
    entity: string,
    id: string,
  ) =>
    Object.fromEntries(
      control.gestures
        .filter((g) => (g.eventEntity ?? g.enumSensor) === entity)
        .map((g) => [g.eventType ?? g.gesture, control.existing[g.key].find((a) => a.id === id)?.match ?? null]),
    );

  it("matches event_type, blueprint, MQTT and enum-sensor handlers to the press they handle", async () => {
    const { inventory } = await read();
    const control = (id: string) => inventory.controls.find((c) => c.id === `device:${id}`)!;
    const desk = control("demo_desk_remote");
    expect(matchesOf(desk, "event.demo_desk_button_event_1", "demo_desk_single")).toEqual({
      "Single press": "exact",
      "Double press": null,
      "Long press": null,
    });
    expect(matchesOf(desk, "event.demo_desk_button_event_2", "demo_desk_double")["Double press"]).toBe("exact");
    expect(matchesOf(desk, "event.demo_desk_button_event_2", "demo_desk_any")["Long press"]).toBe("possible");
    const door = control("demo_door_switch");
    expect(matchesOf(door, "event.demo_door_switch_button_event_3", "demo_door_blueprint")).toEqual({
      "Single press": "exact",
      "Double press": "exact",
      "Long press": null,
    });
    expect(matchesOf(door, "event.demo_door_switch_button_event_4", "demo_door_blueprint")).toEqual({
      "Single press": "exact",
      "Double press": null,
      "Long press": null,
    });
    expect(matchesOf(door, "sensor.demo_door_switch_button_event_1", "demo_door_sensor_single")).toEqual({
      "Single press": "exact",
      "Double press": null,
      "Long press": null,
    });
    expect(door.notes.some((n) => n.includes("reports presses as a sensor value"))).toBe(true);
    const mqtt = control("demo_six_buttons");
    const hit = mqtt.gestures.filter((g) => mqtt.existing[g.key].some((a) => a.id === "demo_mqtt_ui"));
    expect(hit.map((g) => g.trigger.subtype)).toEqual(["1"]);
    expect(hit[0].trigger.type).toBe("remote_button_short_press");
  });
});

describe("call_service", () => {
  it("switches the named automations, and knows no other service", () => {
    const home = buildMockRegistry();
    const automation = home.states.find((s) => s.entity_id.startsWith("automation."))!;
    const call = (service: string) => ({ domain: "automation", service, target: { entity_id: [automation.entity_id] } });
    ok(home, "call_service", call("turn_off"));
    expect(automation.state).toBe("off");
    ok(home, "call_service", call("turn_on"));
    expect(automation.state).toBe("on");
    expect(fails(home, "call_service", call("reload"))).toContain("does not know");
  });
});

describe("call_service for the panel's controls", () => {
  it("changes the state the way the service says", () => {
    const home = buildMockRegistry();
    const light = home.states.find((s) => s.entity_id.startsWith("light."))!;
    const call = (service: string, data?: Record<string, unknown>) =>
      ok(home, "call_service", { domain: "light", service, target: { entity_id: [light.entity_id] }, ...(data ? { service_data: data } : {}) });
    call("turn_on", { brightness_pct: 40 });
    expect(light).toMatchObject({ state: "on", attributes: { brightness_pct: 40 } });
    call("turn_off");
    expect(light.state).toBe("off");
  });
});

describe("subscribe_entities", () => {
  it("sends every wanted state first, then only what changed", () => {
    const home = buildMockRegistry();
    const [one, two] = home.states;
    const sub = mockEntitySubscription(home, [one.entity_id, two.entity_id], () => 5000);
    expect(Object.keys(sub.next()!.a!)).toEqual([one.entity_id, two.entity_id]);
    expect(sub.next()).toBeNull();
    one.state = "changed";
    two.attributes = { added: 1 } as object as typeof two.attributes;
    const event = sub.next()!;
    expect(event.c![one.entity_id]["+"]).toEqual({ s: "changed", lc: 5 });
    expect(event.c![two.entity_id]["+"]).toEqual({ lu: 5, a: { added: 1 } });
    expect(event.c![two.entity_id]["-"]!.a).toContain("friendly_name");
    home.states.splice(0, 1);
    expect(sub.next()).toEqual({ r: [one.entity_id] });
  });
});

describe("mockEntitySubscription without entity ids", () => {
  it("sends every entity, also one that appears later, as Home Assistant does", () => {
    const home = buildMockRegistry();
    const sub = mockEntitySubscription(home);
    expect(Object.keys(sub.next()!.a!)).toHaveLength(home.states.length);
    home.states.push({ entity_id: "lock.late", state: "locked", attributes: {} } as (typeof home.states)[number]);
    expect(Object.keys(sub.next()!.a!)).toEqual(["lock.late"]);
  });
});

describe("device classes in the entity registry", () => {
  const id = "binary_sensor.study_skylight";

  it("leaves both out of the list and puts both in get_entries, null for an unknown id", () => {
    const home = buildMockRegistry();
    for (const entry of ok<Record<string, unknown>[]>(home, "config/entity_registry/list")) {
      expect(entry).not.toHaveProperty("device_class");
      expect(entry).not.toHaveProperty("original_device_class");
    }
    expect(ok(home, "config/entity_registry/get_entries", { entity_ids: [id, "sensor.nothing"] })).toMatchObject({
      [id]: { entity_id: id, device_class: null, original_device_class: "opening" },
      "sensor.nothing": null,
    });
  });

  it("never reports an override as the original, and clearing it brings the original back", () => {
    const home = buildMockRegistry();
    const update = (device_class: string | null) => ok(home, "config/entity_registry/update", { entity_id: id, device_class });
    expect(update("window")).toMatchObject({ entity_entry: { device_class: "window", original_device_class: "opening" } });
    expect(update(null)).toMatchObject({ entity_entry: { device_class: null, original_device_class: "opening" } });
    expect(home.states.find((s) => s.entity_id === id)!.attributes!.device_class).toBe("opening");
    const chosen = home.entities.find((e) => e.entity_id === "binary_sensor.kitchen_motion")!;
    chosen.device_class = "door";
    expect(ok(home, "config/entity_registry/get_entries", { entity_ids: [chosen.entity_id] })).toMatchObject({
      [chosen.entity_id]: { original_device_class: null },
    });
  });
});
