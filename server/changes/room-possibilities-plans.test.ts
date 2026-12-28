// The room page plans one area only, from answers kept per hierarchy. Both must
// give what planning the whole house from scratch gives.
import { describe, expect, it } from "vitest";

import { buildMockRegistry, withRecipeDemo } from "../../scripts/mock-ha-core.ts";
import { assessHouse, EMPTY_GUIDE } from "../../shared/guide.ts";
import { EMPTY_INVENTORY, setAreaType } from "../../shared/inventory.ts";
import { areaCodes, DEFAULT_NAMING } from "../../shared/naming.ts";
import { EMPTY_PARAMETERS } from "../../shared/parameters.ts";
import { NOTHING_INSTALLED, planRecipes } from "../../shared/recipes.ts";
import { furnished } from "../../shared/room-possibilities.fixture.ts";
import { housePossibilities } from "../../shared/room-possibilities.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { buildHierarchy, type RawRegistry } from "../model/hierarchy.ts";

const withGarden = () => {
  const home = furnished();
  home.raw.areas.push({ area_id: "garden", name: "Garden" } as RawRegistry["areas"][number]);
  home.add("garden", "light.garden_path");
  home.add("garden", "light.garden_all", "off", undefined, { entity_id: ["light.garden_path"] });
  home.add("garden", "binary_sensor.garden_pir", "off", "motion");
  home.raw.entities.find((e) => e.entity_id === "light.garden_all")!.platform = "group";
  home.add(null, "person.anna", "home");
  return home.get();
};

// The garden is outdoors: its plan is the one that carries the people.
const SETTINGS = setAreaType(EMPTY_INVENTORY, "garden", "exterior");

const HOMES: [string, () => Hierarchy][] = [
  ["fixture", () => furnished().get()],
  ["fixture with a garden", withGarden],
  ["mock home", () => buildHierarchy(buildMockRegistry() as unknown as RawRegistry, "2026-12-28T00:00:00Z")],
  ["recipe demo", () => buildHierarchy(withRecipeDemo(buildMockRegistry()) as unknown as RawRegistry, "2026-12-28T00:00:00Z")],
];

const freeze = <T>(value: T): T => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
};

const plan = (h: Hierarchy, only?: string) => planRecipes(h, SETTINGS, DEFAULT_NAMING, EMPTY_PARAMETERS, NOTHING_INSTALLED, [], false, only);

describe.each(HOMES)("planning in the %s", (name, build) => {
  it("gives one area the same cells as the whole house", () => {
    const h = build();
    const all = plan(h);
    for (const areaId of Object.keys(h.areas)) expect(plan(h, areaId)).toEqual(all.filter((cell) => cell.areaId === areaId));
  });

  it("mutates neither the hierarchy nor what is kept for it", () => {
    const h = freeze(build());
    const first = structuredClone(plan(h));
    freeze(areaCodes(h, DEFAULT_NAMING));
    // A caller changing the people of one plan must not reach the next one.
    const spoil = (value: unknown): number => {
      if (!value || typeof value !== "object") return 0;
      return Object.entries(value).reduce((found, [key, item]) => {
        if (key !== "person_entities" || !Array.isArray(item)) return found + spoil(item);
        item.push("person.intruder");
        return found + 1;
      }, 0);
    };
    const spoiled = spoil(plan(h));
    if (name === "fixture with a garden") expect(spoiled).toBeGreaterThan(0);
    expect(plan(h)).toEqual(first);
    const areas = assessHouse(h, SETTINGS, DEFAULT_NAMING, EMPTY_PARAMETERS, EMPTY_GUIDE, NOTHING_INSTALLED, []);
    const context = { h, inventory: SETTINGS, naming: DEFAULT_NAMING, parameters: EMPTY_PARAMETERS, installed: NOTHING_INSTALLED, changes: [] };
    expect(() => housePossibilities(context, areas, { controls: {}, starts: {} })).not.toThrow();
  });
});
