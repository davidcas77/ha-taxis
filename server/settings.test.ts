import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { DEFAULT_NAMING } from "../shared/naming.ts";
import { buildMockRegistry } from "../scripts/mock-ha-core.ts";
import { buildHierarchy } from "./model/hierarchy.ts";
import { testStore } from "./ai/test-store.ts";
import {
  checkAreaCodes,
  settingsStore,
  validateGroups,
  validateInventory,
  validateNaming,
  validateNamingIgnores,
  validatePanel,
  validateParameters,
} from "./settings.ts";

const base = { idPattern: DEFAULT_NAMING.idPattern, namePattern: DEFAULT_NAMING.namePattern };

describe("validateNaming", () => {
  it("refuses area codes and type words that aren't objects", () => {
    expect(validateNaming({ ...base, areaCodes: "abc" })).toMatchObject({ ok: false });
    expect(validateNaming({ ...base, areaCodes: ["a"] })).toMatchObject({ ok: false });
    expect(validateNaming({ ...base, typeWords: "x" })).toMatchObject({ ok: false });
  });

  it("keeps only real roles, and only areas Home Assistant has", () => {
    const r = validateNaming(
      { ...base, areaCodes: { kitchen: "Kit", gone: "x" }, typeWords: { light: "lamp", constructor: "x", toString: "y" } },
      new Set(["kitchen"]),
    );
    expect(r).toEqual({
      ok: true,
      value: { ...base, areaCodes: { kitchen: "kit" }, floorCodes: {}, houseGroup: "all", typeWords: { light: "lamp" }, helperNames: {} },
    });
  });

  it("says when a pattern is too long rather than empty", () => {
    const r = validateNaming({ ...base, idPattern: `{area}_{name}${"x".repeat(200)}` });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("longer than 120") });
  });
});

describe("validateGroups", () => {
  const ok = {
    labels: {
      groups: [
        { id: "g1", name: " Rooms ", items: ["a", "b"] },
        { id: "g2", name: "Other", items: ["c"] },
      ],
    },
  };

  it("accepts good groups and trims names", () => {
    const r = validateGroups(ok);
    expect(r).toMatchObject({ ok: true });
    if (r.ok) expect(r.value.labels!.groups[0].name).toBe("Rooms");
    expect(validateGroups({})).toEqual({ ok: true, value: {} });
  });

  it("refuses shapes that aren't plain objects and arrays", () => {
    for (const bad of [
      null,
      [],
      "x",
      3,
      { labels: [] },
      { labels: "x" },
      { labels: { groups: {} } },
      { labels: { groups: ["x"] } },
      { labels: { groups: [{ id: "g", name: "n", items: "a" }] } },
    ]) {
      expect(validateGroups(bad)).toMatchObject({ ok: false });
    }
  });

  it("refuses lists that aren't one of the five", () => {
    expect(validateGroups({ devices: { groups: [] } })).toMatchObject({ ok: false });
    expect(validateGroups({ "category:other": { groups: [] } })).toMatchObject({ ok: false });
    expect(validateGroups(JSON.parse('{"__proto__": {"groups": []}}'))).toMatchObject({ ok: false });
    // Own properties only: an inherited list name doesn't count.
    expect(validateGroups(Object.create({ labels: { groups: [{ id: "x", name: "n", items: [] }] } }))).toEqual({ ok: true, value: {} });
  });

  it("checks ids and names", () => {
    const one = (g: object) => validateGroups({ labels: { groups: [g] } });
    expect(one({ id: "Bad Id", name: "n", items: [] })).toMatchObject({ ok: false });
    expect(one({ id: "", name: "n", items: [] })).toMatchObject({ ok: false });
    expect(one({ id: "x".repeat(41), name: "n", items: [] })).toMatchObject({ ok: false });
    expect(one({ id: "ok_id-1", name: "   ", items: [] })).toMatchObject({ ok: false });
    expect(one({ id: "g", name: "x".repeat(61), items: [] })).toMatchObject({ ok: false });
    expect(one({ id: "g", name: "x".repeat(60), items: [] })).toMatchObject({ ok: true });
    expect(one({ id: "g", name: "n", items: [1] })).toMatchObject({ ok: false });
    expect(
      validateGroups({
        labels: {
          groups: [
            { id: "g", name: "a", items: [] },
            { id: "g", name: "b", items: [] },
          ],
        },
      }),
    ).toMatchObject({ ok: false });
  });

  it("refuses an item in two groups, and says so", () => {
    const r = validateGroups({
      labels: {
        groups: [
          { id: "g1", name: "A", items: ["x"] },
          { id: "g2", name: "B", items: ["x"] },
        ],
      },
    });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("only one group") });
    expect(validateGroups({ labels: { groups: [{ id: "g1", name: "A", items: ["x", "x"] }] } })).toMatchObject({ ok: false });
  });

  it("allows the same item in different lists", () => {
    const g = (items: string[]) => ({ groups: [{ id: "g", name: "A", items }] });
    expect(validateGroups({ labels: g(["x"]), "category:script": g(["x"]) })).toMatchObject({ ok: true });
  });

  it("limits groups and items", () => {
    const many = Array.from({ length: 101 }, (_, i) => ({ id: `g${i}`, name: "n", items: [] }));
    expect(validateGroups({ labels: { groups: many } })).toMatchObject({ ok: false });
    expect(validateGroups({ labels: { groups: many.slice(0, 100) } })).toMatchObject({ ok: true });
    const items = (n: number) => Array.from({ length: n }, (_, i) => `i${i}`);
    expect(validateGroups({ labels: { groups: [{ id: "g", name: "n", items: items(2000) }] } })).toMatchObject({ ok: true });
    expect(
      validateGroups({
        labels: {
          groups: [
            { id: "g", name: "n", items: items(1000) },
            { id: "h", name: "n", items: items(1001).map((x) => `z${x}`) },
          ],
        },
      }),
    ).toMatchObject({ ok: false });
  });
});

describe("validateInventory", () => {
  it("validates and canonically retains explicit room types including an empty choice", () => {
    expect(validateInventory({ areas: { a: { bedroom: true, roomTypes: ["bathroom", "bedroom"] }, b: { roomTypes: [] } } })).toEqual({
      ok: true,
      value: { entities: {}, areas: { a: { bedroom: true, roomTypes: ["bedroom", "bathroom"] }, b: { roomTypes: [] } } },
    });
    for (const roomTypes of [null, "bedroom", ["unknown"], ["bedroom", "bedroom"], [1]])
      expect(validateInventory({ areas: { a: { roomTypes } } })).toMatchObject({ ok: false });
  });
  const good = {
    entities: {
      "light.lamp": { counts: false, light: "night" },
      "binary_sensor.desk_presence": { role: "holds", bed: true },
      "binary_sensor.window_opening": { kind: "door" },
      "media_player.tv": { kind: "speaker" },
    },
    areas: { living_room: { type: "exterior", bedroom: true } },
  };

  it("accepts good choices unchanged", () => {
    expect(validateInventory(good)).toEqual({ ok: true, value: good });
    expect(validateInventory({ entities: {}, areas: {} })).toEqual({ ok: true, value: { entities: {}, areas: {} } });
    expect(validateInventory({})).toEqual({ ok: true, value: { entities: {}, areas: {} } });
  });

  it("drops entries with no choices in them", () => {
    expect(validateInventory({ entities: { "light.lamp": {} }, areas: { garden: {} } })).toEqual({ ok: true, value: { entities: {}, areas: {} } });
  });

  it("refuses shapes that aren't plain objects", () => {
    for (const bad of [
      null,
      [],
      "x",
      3,
      { entities: [] },
      { entities: "x" },
      { areas: [] },
      { areas: 1 },
      { entities: { "light.a": [] } },
      { entities: { "light.a": "x" } },
      { areas: { garden: null } },
    ]) {
      expect(validateInventory(bad)).toMatchObject({ ok: false });
    }
  });

  it("refuses unknown keys, saying which", () => {
    expect(validateInventory({ rooms: {} })).toMatchObject({ ok: false, error: expect.stringContaining("rooms") });
    expect(validateInventory({ entities: { "light.a": { color: "red" } } })).toMatchObject({ ok: false, error: expect.stringContaining("color") });
    expect(validateInventory({ areas: { garden: { size: 3 } } })).toMatchObject({ ok: false, error: expect.stringContaining("size") });
    expect(validateInventory(JSON.parse('{"__proto__": {}}'))).toMatchObject({ ok: false });
  });

  it("checks entity and area ids", () => {
    for (const id of ["lamp", "Light.lamp", "light.Lamp", "light.lamp ", "light.", ".lamp", "light.lamp/x", "light.a.b", ""]) {
      expect(validateInventory({ entities: { [id]: { counts: true } } })).toMatchObject({ ok: false });
    }
    for (const id of ["Garden", "living-room", "", "x".repeat(81), "a b"]) {
      expect(validateInventory({ areas: { [id]: { bedroom: true } } })).toMatchObject({ ok: false });
    }
    expect(validateInventory({ areas: { ["x".repeat(80)]: { bedroom: true } } })).toMatchObject({ ok: true });
    expect(validateInventory({ entities: { "binary_sensor.a_1": { counts: true } } })).toMatchObject({ ok: true });
  });

  it("checks every value", () => {
    const one = (choice: object) => validateInventory({ entities: { "light.a": choice } });
    expect(one({ counts: "yes" })).toMatchObject({ ok: false });
    expect(one({ bed: 1 })).toMatchObject({ ok: false });
    expect(one({ role: "stops" })).toMatchObject({ ok: false });
    expect(one({ light: "bright" })).toMatchObject({ ok: false });
    expect(one({ kind: "lights" })).toMatchObject({ ok: false });
    expect(one({ kind: "motion" })).toMatchObject({ ok: false });
    expect(one({ kind: 3 })).toMatchObject({ ok: false });
    for (const kind of ["door", "window", "speaker", "tv"]) expect(one({ kind })).toMatchObject({ ok: true });
    // The kind of a climate entity is its own choice.
    for (const climate of ["ac", "heating", "valve"]) expect(one({ climate })).toMatchObject({ ok: true, value: { entities: { "light.a": { climate } } } });
    for (const climate of ["boiler", "door", 3, null]) expect(one({ climate }), String(climate)).toMatchObject({ ok: false });
    const area = (choice: object) => validateInventory({ areas: { garden: choice } });
    expect(area({ type: "outdoor" })).toMatchObject({ ok: false });
    expect(area({ bedroom: "no" })).toMatchObject({ ok: false });
    expect(area({ type: "interior" })).toMatchObject({ ok: true });
  });

  it("keeps __proto__ as an area id rather than changing the object", () => {
    const r = validateInventory(JSON.parse('{"areas": {"__proto__": {"bedroom": true}}}'));
    expect(r).toMatchObject({ ok: true });
    if (r.ok) {
      expect(Object.keys(r.value.areas)).toEqual(["__proto__"]);
      expect(Object.getPrototypeOf(r.value.areas)).toBe(Object.prototype);
    }
  });

  it("limits entities and areas", () => {
    const entities = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`light.l${i}`, { counts: false }]));
    const areas = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`a${i}`, { bedroom: true }]));
    expect(validateInventory({ entities: entities(5000) })).toMatchObject({ ok: true });
    expect(validateInventory({ entities: entities(5001) })).toMatchObject({ ok: false });
    expect(validateInventory({ areas: areas(500) })).toMatchObject({ ok: true });
    expect(validateInventory({ areas: areas(501) })).toMatchObject({ ok: false });
  });
});

describe("settingsStore inventory", () => {
  it("starts empty, saves and reads back", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const s = settingsStore(db);
    expect(s.inventory()).toEqual({ entities: {}, areas: {} });
    const value = { entities: { "light.lamp": { counts: false } }, areas: { garden: { type: "exterior" as const } } };
    s.saveInventory(value);
    expect(s.inventory()).toEqual(value);
  });

  it("falls back to empty when the stored value was edited into nonsense", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const s = settingsStore(db);
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("inventory", '{"entities": {"light.a": {"counts": "maybe"}}}');
    expect(s.inventory()).toEqual({ entities: {}, areas: {} });
    db.prepare("UPDATE settings SET value = ? WHERE key = ?").run("{not json", "inventory");
    expect(s.inventory()).toEqual({ entities: {}, areas: {} });
  });
});

describe("validateNamingIgnores", () => {
  it("accepts ignored fields per entity, sorted, and leaves out an entity with nothing ignored", () => {
    expect(validateNamingIgnores({ entities: { "sensor.b": { id: true }, "light.a": { name: true, id: true }, "light.c": { name: false } } })).toEqual({
      ok: true,
      value: { entities: { "light.a": { name: true, id: true }, "sensor.b": { id: true } } },
    });
    expect(validateNamingIgnores({})).toEqual({ ok: true, value: { entities: {} } });
  });

  it("reads the older list of entity ids as both fields ignored, sorted and once", () => {
    expect(validateNamingIgnores({ entities: ["sensor.b", "light.a", "light.a"] })).toEqual({
      ok: true,
      value: { entities: { "light.a": { name: true, id: true }, "sensor.b": { name: true, id: true } } },
    });
    expect(validateNamingIgnores({ entities: [] })).toEqual({ ok: true, value: { entities: {} } });
  });

  it("refuses shapes it can't read", () => {
    const bad = [
      null,
      [],
      "x",
      3,
      { entities: "light.a" },
      { entities: 4 },
      { entities: [1] },
      { entities: ["Light.a"] },
      { entities: ["light"] },
      { entities: ["light.a b"] },
      { entities: [["light.a"]] },
      { entities: { "Light.a": { name: true } } },
      { entities: { "light.a": true } },
      { entities: { "light.a": [] } },
      { entities: { "light.a": { name: "yes" } } },
      { entities: { "light.a": { icon: true } } },
    ];
    for (const b of bad) expect(validateNamingIgnores(b), JSON.stringify(b)).toMatchObject({ ok: false });
  });

  it("refuses unknown keys, saying which, and too many entities", () => {
    expect(validateNamingIgnores({ names: [] })).toMatchObject({ ok: false, error: expect.stringContaining("names") });
    expect(validateNamingIgnores({ entities: { "light.a": { size: true } } })).toMatchObject({ ok: false, error: expect.stringContaining("size") });
    expect(validateNamingIgnores({ entities: Array.from({ length: 5001 }, (_, i) => `light.l${i}`) })).toMatchObject({ ok: false });
    expect(validateNamingIgnores({ entities: Object.fromEntries(Array.from({ length: 5001 }, (_, i) => [`light.l${i}`, { name: true }])) })).toMatchObject({
      ok: false,
    });
  });
});

describe("settingsStore namingIgnores", () => {
  it("starts empty, saves and reads back", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const s = settingsStore(db);
    expect(s.namingIgnores()).toEqual({ entities: {} });
    s.saveNamingIgnores({ entities: { "light.lamp": { name: true } } });
    expect(s.namingIgnores()).toEqual({ entities: { "light.lamp": { name: true } } });
  });

  it("reads a list saved by an older version as both fields ignored", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const s = settingsStore(db);
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("namingIgnores", '{"entities": ["light.lamp"]}');
    expect(s.namingIgnores()).toEqual({ entities: { "light.lamp": { name: true, id: true } } });
  });

  it("falls back to empty when the stored value was edited into nonsense", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const s = settingsStore(db);
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("namingIgnores", '{"entities": [3]}');
    expect(s.namingIgnores()).toEqual({ entities: {} });
    db.prepare("UPDATE settings SET value = ? WHERE key = ?").run("{not json", "namingIgnores");
    expect(s.namingIgnores()).toEqual({ entities: {} });
  });
});

describe("checkAreaCodes", () => {
  const hierarchy = () => {
    const reg = buildMockRegistry();
    reg.areas = [
      { area_id: "kitchen", name: "Kitchen", floor_id: "ground" },
      { area_id: "pantry", name: "Pantry", floor_id: "ground" },
    ];
    reg.devices = [];
    reg.entities = [];
    reg.states = [];
    return buildHierarchy(reg, "now");
  };
  const settings = (areaCodes: Record<string, string>) => ({ ...DEFAULT_NAMING, areaCodes });

  it("accepts codes that are all different", () => {
    expect(checkAreaCodes(settings({ pantry: "store" }), hierarchy())).toBeNull();
  });

  it("refuses a custom code another area already has, naming the code and areas", () => {
    expect(checkAreaCodes(settings({ pantry: "kitchen" }), hierarchy())).toContain("The code “kitchen” is used by Kitchen and Pantry.");
  });

  it("refuses an area id Home Assistant lists twice", () => {
    expect(checkAreaCodes(DEFAULT_NAMING, hierarchy(), ["kitchen", "pantry", "kitchen"])).toContain("kitchen more than once");
  });

  it("holds floors to the same rule: two floors can't end up with one code, whatever its source", () => {
    // The mock house has the floors ground, first, floor_2 and level_1.
    expect(checkAreaCodes({ ...DEFAULT_NAMING, floorCodes: { first: "Ground" } }, hierarchy())).toContain(
      "The code “ground” is used by Ground floor and First floor.",
    );
    expect(checkAreaCodes({ ...DEFAULT_NAMING, floorCodes: { floor_2: "upstairs", level_1: "basement" } }, hierarchy())).toBeNull();
    expect(checkAreaCodes({ ...DEFAULT_NAMING, floorCodes: { first: "ground" } }, hierarchy())).toContain("Give each floor its own code.");
  });
});

describe("validateNaming: floor codes and the house group", () => {
  it("keeps floor codes as slugs, only for floors Home Assistant has", () => {
    const r = validateNaming({ ...base, floorCodes: { ground: "Down Stairs", gone: "x", constructor: "y" } }, undefined, new Set(["ground", "first"]));
    expect(r).toMatchObject({ ok: true, value: { floorCodes: { ground: "down_stairs" } } });
    // Without the floors to check against (Home Assistant can't be read), every code is kept.
    expect(validateNaming({ ...base, floorCodes: { gone: "x" } })).toMatchObject({ ok: true, value: { floorCodes: { gone: "x" } } });
  });

  it("refuses floor codes that are unreadable, empty or too long", () => {
    expect(validateNaming({ ...base, floorCodes: "x" })).toMatchObject({ ok: false });
    expect(validateNaming({ ...base, floorCodes: ["x"] })).toMatchObject({ ok: false });
    expect(validateNaming({ ...base, floorCodes: { ground: "!!!" } })).toMatchObject({
      ok: false,
      error: expect.stringContaining("floor ground has no letters or digits"),
    });
    expect(validateNaming({ ...base, floorCodes: { ground: "x".repeat(41) } })).toMatchObject({ ok: false, error: expect.stringContaining("longer than 40") });
  });

  it("takes the end of the house group's id as a helper name, all by default", () => {
    expect(validateNaming({ ...base })).toMatchObject({ ok: true, value: { houseGroup: "all" } });
    expect(validateNaming({ ...base, houseGroup: "" })).toMatchObject({ ok: true, value: { houseGroup: "all" } });
    expect(validateNaming({ ...base, houseGroup: " house_lights " })).toMatchObject({ ok: true, value: { houseGroup: "house_lights" } });
    for (const bad of ["Bad Id", "_x", "x_", "a__b", "x".repeat(31)]) {
      expect(validateNaming({ ...base, houseGroup: bad }), bad).toMatchObject({ ok: false, error: expect.stringContaining("house light group") });
    }
    expect(validateNaming({ ...base, houseGroup: 5 })).toMatchObject({ ok: false });
  });

  it("keeps old stored settings readable: no floor codes or house group stored means the defaults", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const store = settingsStore(db);
    db.prepare("INSERT INTO settings (key, value) VALUES ('naming', ?)").run(
      JSON.stringify({ idPattern: "{area}_{name}", namePattern: "{Name}", areaCodes: {}, typeWords: {}, helperNames: {} }),
    );
    expect(store.naming()).toMatchObject({ floorCodes: {}, houseGroup: "all" });
    store.saveNaming({ ...DEFAULT_NAMING, floorCodes: { ground: "down" }, houseGroup: "house" });
    expect(store.naming()).toMatchObject({ floorCodes: { ground: "down" }, houseGroup: "house" });
  });
});

describe("validateNaming: helper names", () => {
  it("saves shared type words and independent aggregation markers", () => {
    const markers = { motion: "all", door: "all", temperature: "avg" };
    const words = { door: "entry", window: "window" };
    const result = validateNaming({ ...base, typeWords: words, aggregationMarkers: markers });
    expect(result).toMatchObject({ ok: true, value: { typeWords: words, aggregationMarkers: markers } });
    if (!result.ok) throw new Error(result.error);
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const settings = settingsStore(db);
    settings.saveNaming(result.value);
    expect(settings.naming()).toMatchObject({ typeWords: words, aggregationMarkers: markers });
    db.close();
  });

  it("validates markers and their combination with shared type words", () => {
    for (const value of [3, "two words", "_all", "all_", "a__b", "x".repeat(31)]) {
      expect(validateNaming({ ...base, aggregationMarkers: { door: value } }), JSON.stringify(value)).toMatchObject({ ok: false });
    }
    expect(validateNaming({ ...base, typeWords: { door: "motion" }, aggregationMarkers: {} })).toMatchObject({ ok: false });
    expect(validateNaming({ ...base, typeWords: { door: "x".repeat(28) }, aggregationMarkers: {} })).toMatchObject({ ok: false });
  });

  it("keeps only the names that differ from the default, for real helpers", () => {
    const r = validateNaming({ ...base, helperNames: { lights: "lamps", motion: "motions", media: "", bogus: "x", constructor: "y" } });
    expect(r).toMatchObject({ ok: true, value: { helperNames: { lights: "lamps" } } });
  });

  it("refuses a name that isn't a lower-case slug, naming the helper", () => {
    for (const bad of ["Lamps", "two words", "x".repeat(31), "_a", "a__b", "café"]) {
      expect(validateNaming({ ...base, helperNames: { lights: bad } }), bad).toMatchObject({
        ok: false,
        error: expect.stringContaining("helper name for lights"),
      });
    }
    expect(validateNaming({ ...base, helperNames: { lights: 5 } })).toMatchObject({ ok: false });
    expect(validateNaming({ ...base, helperNames: "x" })).toMatchObject({ ok: false });
    expect(validateNaming({ ...base, helperNames: ["x"] })).toMatchObject({ ok: false });
  });

  it("refuses two helpers with the same name, defaults included", () => {
    expect(validateNaming({ ...base, helperNames: { lights: "x", motion: "x" } })).toMatchObject({ ok: false });
    // "motion_all" is the default of motion.
    expect(validateNaming({ ...base, helperNames: { lights: "motion_all" } })).toMatchObject({ ok: false, error: expect.stringContaining("Motion") });
    // Freeing it first makes it available.
    expect(validateNaming({ ...base, helperNames: { lights: "motion_all", motion: "pirs" } })).toMatchObject({ ok: true });
  });

  it("is stored and read back, and settings saved before helper names existed still load", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const store = settingsStore(db);
    db.prepare("INSERT INTO settings (key, value) VALUES ('naming', ?)").run(
      JSON.stringify({ idPattern: "{area}_{name}", namePattern: "{Name}", areaCodes: {}, typeWords: {} }),
    );
    expect(store.naming().helperNames).toEqual({});
    store.saveNaming({ ...DEFAULT_NAMING, helperNames: { lights: "lamps" } });
    expect(store.naming().helperNames).toEqual({ lights: "lamps" });
  });
});

describe("validateParameters", () => {
  it("validates Space values and keeps area-only settings out of Space rows", () => {
    const spaces = { studio: { notify_targets: ["notify.mobile_app_phone"], hold_timeout: 7 } };
    const areas = { kitchen: { leak_valve_entity: "valve.water" } };
    expect(validateParameters({ spaces, areas })).toEqual({ ok: true, value: { house: {}, types: {}, spaces, areas } });
    expect(validateParameters({ spaces: { "new:label:1": { hold_timeout: 7 } } }).ok).toBe(false);
    expect(validateParameters({ spaces: { studio: { main_lights: ["light.one"] } } }).ok).toBe(false);
    expect(validateParameters({ areas: { kitchen: { announce_volume: 20 } } }).ok).toBe(false);
    expect(validateParameters({ spaces: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`s${i}`, {}])) }).ok).toBe(false);
  });
  const ok = {
    house: { night_start: "22:00", hold_timeout: 8 },
    types: { exterior: { hold_timeout: 2 } },
    areas: { kitchen: { day_kelvin: 3500, transition: 0 } },
  };

  it("validates independent motion light lists including an explicit empty selection", () => {
    const value = { areas: { kitchen: { ambient_lights: [], night_lights: ["light.main"] } } };
    expect(validateParameters(value)).toEqual({ ok: true, value: { house: {}, types: {}, ...value } });
    for (const key of ["main_lights", "strong_lights", "ambient_lights", "night_lights"]) {
      expect(validateParameters({ house: { [key]: [] } }).ok).toBe(false);
      expect(validateParameters({ areas: { kitchen: { [key]: ["switch.unsafe"] } } }).ok).toBe(false);
      expect(validateParameters({ areas: { kitchen: { [key]: Array.from({ length: 21 }, (_, i) => `light.l${i}`) } } }).ok).toBe(false);
    }
  });

  it("takes entry lights for an area only", () => {
    const entry = { entry_lights: ["light.kitchen_main", "light.kitchen_spots"] };
    expect(validateParameters({ areas: { kitchen: entry } })).toEqual({ ok: true, value: { house: {}, types: {}, areas: { kitchen: entry } } });
    expect(validateParameters({ house: entry })).toMatchObject({ ok: false, error: expect.stringContaining("can only be set for one area (the house)") });
    expect(validateParameters({ types: { interior: entry } })).toMatchObject({ ok: false, error: expect.stringContaining("can only be set for one area") });
    for (const bad of [[], "light.a", ["switch.a"], ["light.a", "light.a"], [1]]) {
      expect(validateParameters({ areas: { kitchen: { entry_lights: bad } } }), JSON.stringify(bad)).toMatchObject({
        ok: false,
        error: expect.stringContaining("Motion lights must be a list"),
      });
    }
  });

  it("accepts what the editor produces, and empty settings", () => {
    expect(validateParameters(ok)).toEqual({ ok: true, value: ok });
    expect(validateParameters({})).toEqual({ ok: true, value: { house: {}, types: {}, areas: {} } });
  });

  it("refuses anything that is not a known parameter, with a message", () => {
    expect(validateParameters({ house: { bogus: 1 } })).toMatchObject({ ok: false, error: expect.stringContaining("bogus isn't a parameter") });
    expect(validateParameters({ house: { constructor: 1 } })).toMatchObject({ ok: false });
    expect(validateParameters({ areas: { kitchen: { toString: 1 } } })).toMatchObject({ ok: false });
    expect(validateParameters({ other: {} })).toMatchObject({ ok: false, error: expect.stringContaining("other") });
  });

  it("holds values to their range, step and type, naming where", () => {
    expect(validateParameters({ areas: { kitchen: { hold_timeout: 241 } } })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/between 1 and 240.*area kitchen/),
    });
    expect(validateParameters({ house: { hold_timeout: 0 } })).toMatchObject({ ok: false });
    expect(validateParameters({ house: { hold_timeout: "5" } })).toMatchObject({ ok: false });
    expect(validateParameters({ house: { hold_timeout: null } })).toMatchObject({ ok: false });
    expect(validateParameters({ house: { night_start: "25:00" } })).toMatchObject({ ok: false });
    expect(validateParameters({ house: { night_start: 2300 } })).toMatchObject({ ok: false });
    expect(validateParameters({ house: { hold_timeout: 1 } })).toMatchObject({ ok: true });
    expect(validateParameters({ house: { hold_timeout: 240 } })).toMatchObject({ ok: true });
  });

  it("takes the extended, sleep, override and media values, held to their ranges", () => {
    const good = { house: { extended_after: 45, extended_hold: 20, sleep_hold: 90, override_duration: 0, media_off_after: 10, tv_off_after: 60 } };
    expect(validateParameters(good)).toEqual({ ok: true, value: { ...good, types: {}, areas: {} } });
    // 0 is a value for the override (until the area clears) and for nothing else here.
    expect(validateParameters({ house: { override_duration: 240 } })).toMatchObject({ ok: true });
    expect(validateParameters({ house: { override_duration: 241 } })).toMatchObject({ ok: false });
    for (const key of ["extended_after", "extended_hold", "sleep_hold", "media_off_after", "tv_off_after"]) {
      expect(validateParameters({ areas: { kitchen: { [key]: 0 } } }), key).toMatchObject({ ok: false });
      expect(validateParameters({ areas: { kitchen: { [key]: 1.5 } } }), key).toMatchObject({ ok: false });
    }
  });

  it("takes the climate values: temperatures, delays, yes/no, the season, presets, the house switches and the comfort periods", () => {
    const good = {
      house: {
        comfort_temp: 22.5,
        frost_temp: 5,
        window_delay: 0,
        comfort_needs_occupancy: false,
        auto_hvac_on: true,
        season: "cooling",
        comfort_periods: "Mon-Fri 06:30-08:30 17:00-23:00; Sat-Sun 08:00-23:00",
        preset_eco: "Eco",
        away_mode_entity: "input_boolean.away_mode",
        sleep_mode_entity: "input_boolean.sleep_mode",
      },
      areas: { bedroom: { comfort_needs_occupancy: true, sleep_temp: 17 } },
    };
    expect(validateParameters(good)).toEqual({ ok: true, value: { types: {}, ...good } });
    // Booleans stay booleans through the check.
    const checked = validateParameters(good);
    expect(checked.ok && checked.value.house.auto_hvac_on).toBe(true);
    for (const bad of [
      { house: { comfort_temp: 22.3 } },
      { house: { comfort_temp: 36 } },
      { house: { frost_temp: 16 } },
      { house: { window_delay: 61 } },
      { house: { eco_after_clear: 0 } },
      { house: { auto_hvac_on: "true" } },
      { house: { auto_hvac_on: 1 } },
      { house: { season: "auto" } },
      { house: { comfort_periods: "nope" } },
      { house: { comfort_periods: "Mon-Fri 08:00-07:00" } },
      { house: { preset_eco: "x".repeat(41) } },
      { house: { preset_eco: 5 } },
      { house: { away_mode_entity: "switch.away" } },
      { house: { away_mode_entity: "input_boolean." } },
      { areas: { kitchen: { sleep_mode_entity: 5 } } },
    ]) {
      expect(validateParameters(bad), JSON.stringify(bad)).toMatchObject({ ok: false });
    }
    expect(validateParameters({ areas: { kitchen: { comfort_periods: "Mon 8:00-9:00" } } })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Comfort periods.*area kitchen/),
    });
  });

  it("allows only interior and exterior as types, and ids as the editor writes them", () => {
    expect(validateParameters({ types: { basement: { hold_timeout: 3 } } })).toMatchObject({ ok: false });
    expect(validateParameters({ areas: { "../x": {} } })).toMatchObject({ ok: false });
    expect(validateParameters({ areas: { ["a".repeat(81)]: {} } })).toMatchObject({ ok: false });
    expect(validateParameters({ areas: { ["a".repeat(80)]: { hold_timeout: 3 } } })).toMatchObject({ ok: true });
  });

  it("refuses shapes it cannot read", () => {
    for (const bad of [null, "x", 5, [], { house: [] }, { house: "x" }, { types: [] }, { areas: [1] }, { areas: { kitchen: 5 } }, { areas: { kitchen: [] } }]) {
      expect(validateParameters(bad), JSON.stringify(bad)).toMatchObject({ ok: false });
    }
  });

  it("drops empty levels and keeps an id like __proto__ as a key", () => {
    const r = validateParameters(
      JSON.parse('{"areas": {"kitchen": {}, "__proto__": {"hold_timeout": 3}}, "floors": {"ground": {}}, "types": {"interior": {}}}'),
    );
    expect(r).toMatchObject({ ok: true });
    if (r.ok) {
      expect(Object.keys(r.value.areas)).toEqual(["__proto__"]);
      expect(Object.getPrototypeOf(r.value.areas)).toBe(Object.prototype);
      expect(Object.hasOwn(r.value.areas, "__proto__")).toBe(true);
      expect("floors" in r.value).toBe(false);
      expect(r.value.types).toEqual({});
    }
  });

  it("limits areas", () => {
    const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`a${i}`, { hold_timeout: 3 }]));
    expect(validateParameters({ areas: many(500) })).toMatchObject({ ok: true });
    expect(validateParameters({ areas: many(501) })).toMatchObject({ ok: false });
  });

  it("ignores values saved for floors by an older version, whatever they hold, and leaves them out of what it returns", () => {
    const old = { house: { hold_timeout: 8 }, floors: { ground: { hold_timeout: 7, bogus: 1 }, "Not An Id": 5 }, areas: { kitchen: { hold_timeout: 2 } } };
    const r = validateParameters(old);
    expect(r).toEqual({ ok: true, value: { house: { hold_timeout: 8 }, types: {}, areas: { kitchen: { hold_timeout: 2 } } } });
    expect(validateParameters({ floors: "x" })).toEqual({ ok: true, value: { house: {}, types: {}, areas: {} } });
    expect(validateParameters({ floors: null })).toEqual({ ok: true, value: { house: {}, types: {}, areas: {} } });
  });
});

describe("settingsStore parameters", () => {
  it("starts empty, saves and reads back", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const s = settingsStore(db);
    expect(s.parameters()).toEqual({ house: {}, types: {}, areas: {} });
    const value = { house: { night_start: "22:00" }, types: {}, areas: { kitchen: { hold_timeout: 8 } } };
    s.saveParameters(value);
    expect(s.parameters()).toEqual(value);
  });

  it("falls back to empty when the stored value was edited into nonsense", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const s = settingsStore(db);
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("parameters", '{"house": {"hold_timeout": 9999}}');
    expect(s.parameters()).toEqual({ house: {}, types: {}, areas: {} });
    db.prepare("UPDATE settings SET value = ? WHERE key = ?").run("{not json", "parameters");
    expect(s.parameters()).toEqual({ house: {}, types: {}, areas: {} });
  });

  it("reads a floor's values saved by an older version as nothing, and a save leaves them out", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const s = settingsStore(db);
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(
      "parameters",
      '{"house": {"hold_timeout": 8}, "floors": {"ground": {"hold_timeout": 7}}, "areas": {}}',
    );
    const read = s.parameters();
    expect(read).toEqual({ house: { hold_timeout: 8 }, types: {}, areas: {} });
    s.saveParameters(read);
    expect(JSON.parse((db.prepare("SELECT value FROM settings WHERE key = ?").get("parameters") as { value: string }).value)).not.toHaveProperty("floors");
  });
});

describe("validateInventory: appliances", () => {
  it("takes the appliance mark as a yes or a no", () => {
    const good = { entities: { "sensor.washer_power": { appliance: true } }, areas: {} };
    expect(validateInventory(good)).toEqual({ ok: true, value: good });
    expect(validateInventory({ entities: { "sensor.washer_power": { appliance: "yes" } } })).toMatchObject({
      ok: false,
      error: expect.stringContaining("appliance for sensor.washer_power must be true or false"),
    });
  });
});

describe("validateParameters: the house-only values and the later recipes", () => {
  it("takes the notify services, the text-to-speech entity and the volume for the house only", () => {
    const house = { notify_targets: ["notify.mobile_app_phone"], tts_entity: "tts.cloud", announce_volume: 30 };
    expect(validateParameters({ house })).toEqual({ ok: true, value: { house, types: {}, areas: {} } });
    for (const key of Object.keys(house)) {
      const value = house[key as keyof typeof house];
      expect(validateParameters({ types: { exterior: { [key]: value } } }), key).toMatchObject({
        ok: false,
        error: expect.stringContaining("can only be set for the house (exterior areas)"),
      });
      if (key === "announce_volume") expect(validateParameters({ areas: { kitchen: { [key]: value } } }), key).toMatchObject({ ok: false });
      else expect(validateParameters({ areas: { kitchen: { [key]: value } } }), key).toMatchObject({ ok: true });
    }
  });

  it("refuses services that are not notify services, naming where", () => {
    for (const bad of [[], ["light.a"], ["notify.a", "notify.a"], "notify.a", ["notify.A"]]) {
      expect(validateParameters({ house: { notify_targets: bad } }), JSON.stringify(bad)).toMatchObject({
        ok: false,
        error: expect.stringMatching(/Notify services must be a list of 1 to 20 notify services.*the house/),
      });
    }
  });

  it("takes the fan, exterior and safety values for every level", () => {
    const values = {
      fan_rate_on: 0.05,
      fan_reference: "sensor.house_humidity",
      fan_suppress_in_sleep: true,
      exterior_sunset_offset: -30,
      exterior_clock: 90,
      door_open_after: 5,
      left_open_repeat: 10,
      appliance_run_watts: 20,
      humidity_hold_rate: 0.02,
    };
    const ok = { house: {}, types: { exterior: { exterior_sunset_offset: -30 } }, areas: { bathroom: values } };
    expect(validateParameters(ok)).toEqual({ ok: true, value: ok });
    expect(validateParameters({ areas: { bathroom: { fan_rate_on: 0.0005 } } })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/between 0.001 and 1.*area bathroom/),
    });
    expect(validateParameters({ house: { exterior_sunset_offset: 3 } })).toMatchObject({ ok: false });
  });
});

describe("validateInventory: TV occupancy", () => {
  it("accepts the three roles and rejects invalid values and unknown choices", () => {
    for (const role of ["ignore", "starts", "holds"]) {
      const value = { entities: { "media_player.tv": { tvOccupancyRole: role } }, areas: {} };
      expect(validateInventory(value)).toEqual({ ok: true, value });
    }
    for (const role of ["always", null, true, 1])
      expect(validateInventory({ entities: { "media_player.tv": { tvOccupancyRole: role } } })).toMatchObject({ ok: false });
    expect(validateInventory({ entities: { "media_player.tv": { unknownTvSetting: true } } })).toMatchObject({ ok: false });
  });
  it("validates, canonicalizes and persists the per-area applicability choice", () => {
    const value = {
      entities: { "media_player.tv": { counts: false, tvOccupancyRole: "starts" as const } },
      areas: { living_room: { tvOccupancyNotApplicable: true as const } },
    };
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const store = settingsStore(db);
    expect(validateInventory(value)).toEqual({ ok: true, value });
    store.saveInventory(value);
    expect(store.inventory()).toEqual(value);
    expect(validateInventory({ areas: { living_room: { tvOccupancyNotApplicable: false } } })).toEqual({ ok: true, value: { entities: {}, areas: {} } });
    for (const invalid of [null, 0, "true", {}, []])
      expect(validateInventory({ areas: { living_room: { tvOccupancyNotApplicable: invalid } } })).toMatchObject({ ok: false });
    db.close();
  });
});

describe("area recipe preferences", () => {
  it("validates and persists only bounded area recipe choices", () => {
    const value = { entities: { "light.lamp": { counts: false } }, areas: { garden: { recipePreferences: { motion_lights: false } } } };
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const store = settingsStore(db);
    expect(validateInventory(value)).toEqual({ ok: true, value });
    store.saveInventory(value);
    expect(store.inventory()).toEqual(value);
    for (const preferences of [{ goodbye: false }, { unknown: false }, { occupancy: "no" }, []])
      expect(validateInventory({ areas: { garden: { recipePreferences: preferences } } })).toMatchObject({ ok: false });
    expect(validateInventory({ areas: { garden: { recipePreferences: { occupancy: true } } } })).toEqual({
      ok: true,
      value: { entities: {}, areas: { garden: { recipePreferences: { occupancy: true } } } },
    });
  });
});

describe("settingsStore handovers", () => {
  const record = {
    automationId: "taxis_motion_lights_study",
    name: "Study",
    state: "live",
    at: "2026-01-01",
    stoodDown: [{ id: "a", name: "A" }],
  } as const;

  it("saves the records and leaves out what it can't read", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const s = settingsStore(db);
    expect(s.handovers()).toEqual([]);
    s.saveHandovers([{ ...record, stoodDown: [...record.stoodDown] }]);
    expect(s.handovers()).toEqual([record]);
    db.prepare("UPDATE settings SET value = ? WHERE key = 'handovers'").run(
      JSON.stringify([record, { ...record, state: "other" }, { ...record, stoodDown: [{}] }]),
    );
    expect(s.handovers()).toEqual([record]);
    db.prepare("UPDATE settings SET value = 'not json' WHERE key = 'handovers'").run();
    expect(s.handovers()).toEqual([]);
  });
});

describe("panel favourites", () => {
  it("keeps the order, drops repeats and refuses what isn't 60 entity ids at most", () => {
    expect(validatePanel({ favourites: ["scene.b", "light.a", "scene.b"] })).toEqual({ ok: true, value: { favourites: ["scene.b", "light.a"] } });
    for (const bad of [null, {}, { favourites: "light.a" }, { favourites: ["Light"] }, { favourites: Array.from({ length: 61 }, (_, i) => `light.a${i}`) }])
      expect(validatePanel(bad).ok).toBe(false);
  });

  it("stores them, and reads a damaged row as none", () => {
    const { store, close } = testStore();
    const settings = settingsStore(store.db);
    expect(settings.panel()).toEqual({ favourites: [] });
    settings.savePanel({ favourites: ["light.gone"] });
    expect(settings.panel()).toEqual({ favourites: ["light.gone"] });
    store.db.prepare("UPDATE settings SET value = 'x' WHERE key = 'panel'").run();
    expect(settings.panel()).toEqual({ favourites: [] });
    close();
  });
});
