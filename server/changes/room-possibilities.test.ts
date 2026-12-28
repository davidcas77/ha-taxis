// Set up queues in one batch what the step by step setup queues one press at a
// time. Both go through the real change store.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import type { AreaRecipeKey } from "../../shared/blueprints.ts";
import { assessHouse, EMPTY_GUIDE } from "../../shared/guide.ts";
import { helperChangeInputs, planHelpers, type HelperKey } from "../../shared/helpers.ts";
import { EMPTY_INVENTORY, setRecipeWanted } from "../../shared/inventory.ts";
import { DEFAULT_NAMING } from "../../shared/naming.ts";
import { EMPTY_PARAMETERS, setParameter, type ParameterSettings } from "../../shared/parameters.ts";
import { NOTHING_INSTALLED, planRecipes, recipeChangeInputs } from "../../shared/recipes.ts";
import { furnished } from "../../shared/room-possibilities.fixture.ts";
import { planSetup, type PossibilityKey } from "../../shared/room-possibilities.ts";
import type { ChangeInput } from "../../shared/types.ts";
import { buildHierarchy } from "../model/hierarchy.ts";
import { overlayChanges } from "./overlay.ts";
import { changeStore } from "./store.ts";

function store() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE changes (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, op TEXT NOT NULL, target_id TEXT NOT NULL,
    scope TEXT, before TEXT NOT NULL, after TEXT NOT NULL, created_at TEXT NOT NULL)`);
  return changeStore(db);
}

const CASES: { key: PossibilityKey; area: string; helpers: HelperKey[]; recipes: AreaRecipeKey[]; parameters?: ParameterSettings }[] = [
  { key: "motion_lights", area: "living_room", helpers: ["lights", "illuminance"], recipes: ["occupancy", "motion_lights"] },
  { key: "area_climate", area: "living_room", helpers: ["window"], recipes: ["occupancy", "area_climate"] },
  {
    key: "area_climate",
    area: "living_room",
    helpers: ["window", "temperature"],
    recipes: ["occupancy", "area_climate"],
    parameters: setParameter(EMPTY_PARAMETERS, { level: "house" }, "auto_hvac_on", true),
  },
  { key: "media_off", area: "living_room", helpers: ["media"], recipes: ["occupancy", "media_off"] },
  { key: "bathroom_fan", area: "bathroom", helpers: ["humidity"], recipes: ["bathroom_fan"] },
  { key: "left_open", area: "living_room", helpers: [], recipes: ["left_open"] },
];

describe("Set up", () => {
  it.each(CASES)("queues for $key what the presses queue one by one", ({ key, area, helpers, recipes, parameters = EMPTY_PARAMETERS }) => {
    const home = furnished();
    const live = home.get();
    const stepwise = store();
    // What the app shows after each press: the change list laid over the read.
    const preview = () => buildHierarchy(overlayChanges(home.raw, stepwise.list()), live.fetchedAt);
    const press = (inputs: ChangeInput[]) => {
      expect(inputs.length).toBeGreaterThan(0);
      expect(stepwise.addMany(inputs, live)).toBeNull();
    };
    // The step by step setup first enables the planned automations for the room.
    const enabled = recipes.reduce((next, recipe) => setRecipeWanted(next, area, recipe, true, live), EMPTY_INVENTORY);
    for (const helper of helpers) {
      const row = planHelpers(preview(), EMPTY_INVENTORY, DEFAULT_NAMING, stepwise.list()).find((item) => item.areaId === area && item.key === helper)!;
      press(helperChangeInputs(row));
    }
    for (const recipe of recipes) {
      const cell = planRecipes(preview(), enabled, DEFAULT_NAMING, parameters, NOTHING_INSTALLED, stepwise.list()).find(
        (item) => item.areaId === area && item.recipe === recipe,
      )!;
      expect(cell.missing).toEqual([]);
      press(recipeChangeInputs([cell]));
    }

    const context = {
      h: live,
      inventory: EMPTY_INVENTORY,
      naming: DEFAULT_NAMING,
      parameters,
      installed: NOTHING_INSTALLED,
      changes: [],
    };
    const assessment = assessHouse(live, EMPTY_INVENTORY, DEFAULT_NAMING, parameters, EMPTY_GUIDE, NOTHING_INSTALLED, []);
    const plan = planSetup(
      context,
      assessment.find((item) => item.areaId === area)!,
      key,
    );
    if (!plan.ok) throw new Error(plan.blockers.join("; "));
    const batch = store();
    expect(batch.addMany(plan.inputs, live)).toBeNull();

    const shown = (list: ReturnType<typeof batch.list>) => list.map(({ kind, op, targetId, after }) => ({ kind, op, targetId, after }));
    expect(shown(batch.list())).toEqual(shown(stepwise.list()));
    // One blueprint and one helper each, however many parts ask for them.
    const targets = batch.list().map((change) => `${change.kind}:${change.targetId}`);
    expect(new Set(targets).size).toBe(targets.length);
  });
});
