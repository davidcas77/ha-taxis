import { describe, expect, it } from "vitest";

import { buildMockRegistry } from "../../scripts/mock-ha-core.ts";
import { CATEGORY_SCOPES } from "../../shared/types.ts";
import { fakeHa, onlyParts } from "../references/fake-ha.ts";
import { FULL_READ, READS, readRegistry } from "./registry.ts";

// A partial read asks for exactly the pieces it names and leaves the others
// EMPTY, so a check that asked for too little fails instead of trusting old data.

const commandsOf = async (scope?: Parameters<typeof readRegistry>[1]) => {
  const fake = fakeHa(buildMockRegistry());
  const raw = await readRegistry(fake.ha, scope);
  return { raw, types: fake.ws.map((c) => c.type) };
};

describe("readRegistry", () => {
  it("reads everything by default: twelve commands and one batch of device classes", async () => {
    const { raw, types } = await commandsOf();
    expect(types.sort()).toEqual(
      [
        "get_config",
        "config/floor_registry/list",
        "config/area_registry/list",
        "config/device_registry/list",
        "config/entity_registry/list",
        "config/entity_registry/get_entries",
        "config/label_registry/list",
        "get_states",
        "config_entries/get",
        ...CATEGORY_SCOPES.map(() => "config/category_registry/list"),
      ].sort(),
    );
    expect(types).toHaveLength(9 + CATEGORY_SCOPES.length);
    expect(raw.areas.length).toBeGreaterThan(0);
    expect(raw.states.length).toBeGreaterThan(0);
    expect(raw.config.version).toBeDefined();
  });

  it("the states alone are one command", async () => {
    const { raw, types } = await commandsOf(READS.states);
    expect(types).toEqual(["get_states"]);
    expect(raw.states.length).toBeGreaterThan(0);
    expect(raw).toMatchObject({ floors: [], areas: [], devices: [], entities: [], labels: [], integrations: [], config: {} });
  });

  it("the registries leave out the states, the home's name and the integration list", async () => {
    const { raw, types } = await commandsOf(READS.registries);
    expect(types).not.toContain("get_states");
    expect(types).not.toContain("get_config");
    expect(types).not.toContain("config_entries/get");
    expect(types).toHaveLength(6 + CATEGORY_SCOPES.length);
    expect(raw.states).toEqual([]);
    expect(raw.entities.length).toBeGreaterThan(0);
  });

  it("the helper and automation checks read the entity registry, the areas and the states, and nothing else", async () => {
    const { raw, types } = await commandsOf(READS.entitiesAndStates);
    expect(types.sort()).toEqual(["config/area_registry/list", "config/entity_registry/list", "get_states"]);
    expect(raw.devices).toEqual([]);
  });

  it("the hierarchy read builds the same hierarchy as a full one apart from the home's name", async () => {
    const full = await commandsOf(FULL_READ);
    const part = await commandsOf(READS.hierarchy);
    expect(part.types).toHaveLength(full.types.length - 2);
    expect(part.raw.entities).toEqual(full.raw.entities);
    expect(part.raw.states).toEqual(full.raw.states);
  });

  const classes = (raw: { entities: { entity_id: string; device_class?: string | null; original_device_class?: string | null }[] }, id: string) => {
    const e = raw.entities.find((x) => x.entity_id === id)!;
    return "device_class" in e ? [e.device_class, e.original_device_class] : "unread";
  };
  const window = "binary_sensor.study_skylight";
  const other = "binary_sensor.kitchen_motion";

  it("reads a chosen class and an unset one", async () => {
    const fake = fakeHa(buildMockRegistry());
    fake.home.entities.find((e) => e.entity_id === window)!.device_class = "window";
    const raw = await readRegistry(fake.ha);
    expect(classes(raw, window)).toEqual(["window", null]);
    expect(classes(raw, other)).toEqual([null, "motion"]);
    expect(classes(raw, "light.desk")).toBe("unread");
  });

  it("leaves both fields off when the entry is missing or malformed, or the command fails", async () => {
    for (const entry of [null, "window", [], {}, { device_class: 3 }, Object.create({ device_class: null })]) {
      const fake = fakeHa(buildMockRegistry());
      const command = <T>(type: string, payload?: Record<string, unknown>) =>
        type === "config/entity_registry/get_entries" ? Promise.resolve({ [window]: entry } as T) : fake.ha.command<T>(type, payload);
      expect(classes(await readRegistry({ command }), window), JSON.stringify(entry)).toBe("unread");
    }
    const fake = fakeHa(buildMockRegistry());
    fake.failRead.add("config/entity_registry/get_entries");
    const raw = await readRegistry(fake.ha);
    expect(classes(raw, window)).toBe("unread");
    expect(raw.states.length).toBeGreaterThan(0);
  });

  it("asks in batches of at most 100, only for the four domains, and a failed batch is alone", async () => {
    const fake = fakeHa(buildMockRegistry());
    for (let i = 0; i < 250; i++) fake.home.entities.push({ entity_id: `sensor.extra_${i}`, platform: "demo" });
    const asked: string[][] = [];
    const command = <T>(type: string, payload?: Record<string, unknown>) => {
      if (type !== "config/entity_registry/get_entries") return fake.ha.command<T>(type, payload);
      asked.push(payload!.entity_ids as string[]);
      return asked.length === 2 ? Promise.reject(new Error("forced")) : fake.ha.command<T>(type, payload);
    };
    const raw = await readRegistry({ command });
    const wanted = fake.home.entities.map((e) => e.entity_id).filter((id) => /^(binary_sensor|cover|sensor|switch)\./.test(id));
    expect(asked.flat()).toEqual(wanted);
    expect(asked.every((batch) => batch.length <= 100)).toBe(true);
    expect(asked.length).toBeGreaterThan(2);
    const unread = raw.entities.filter((e) => wanted.includes(e.entity_id) && !("device_class" in e)).map((e) => e.entity_id);
    expect(unread).toEqual(asked[1]);
  });

  it("asks nothing without the entities part, or when no entity has a device class", async () => {
    for (const scope of [READS.states, READS.entitiesAndStates, ["deviceClasses"] as const]) {
      expect((await commandsOf(scope)).types).not.toContain("config/entity_registry/get_entries");
    }
    const home = buildMockRegistry();
    home.entities = home.entities.filter((e) => e.entity_id.startsWith("light."));
    const fake = fakeHa(home);
    await readRegistry(fake.ha);
    expect(fake.ws.map((c) => c.type)).not.toContain("config/entity_registry/get_entries");
  });

  it("fakes used by the tests blank the same pieces as the real read", async () => {
    for (const scope of [READS.states, READS.registries, READS.entitiesAndStates, READS.hierarchy]) {
      const fake = fakeHa(buildMockRegistry());
      const real = await readRegistry(fake.ha, scope);
      const faked = onlyParts(fakeHa(buildMockRegistry()).home, scope);
      for (const key of ["floors", "areas", "devices", "entities", "labels", "states", "integrations"] as const) {
        expect((faked[key] ?? []).length > 0, `${key} in ${scope.join(",")}`).toBe((real[key] ?? []).length > 0);
      }
    }
  });
});
