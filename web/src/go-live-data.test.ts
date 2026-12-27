import { describe, expect, it } from "vitest";
import type { HandoverOther, HandoverRow } from "../../shared/handover.ts";
import type { RecipeCell } from "../../shared/recipes.ts";
import { ago, bothOn, defaultStandDown, factLine, groupRows, installable, installFact, liveSummary } from "./go-live-data.ts";

const other = (patch: Partial<HandoverOther>): HandoverOther => ({
  id: "1",
  entityId: "automation.mine",
  name: "Mine",
  state: "on",
  editable: true,
  match: "same-job",
  shares: [],
  alsoUses: [],
  alsoControls: [],
  ...patch,
});
const row = (patch: Partial<HandoverRow>): HandoverRow => ({
  automationId: "taxis_motion_lights_hall",
  entityId: "automation.hall",
  name: "Hall",
  areaId: "hall",
  areaName: "Hall",
  recipe: "motion_lights",
  status: "ready",
  lastRun: null,
  outputs: [],
  others: [],
  blockers: [],
  warnings: [],
  handedOver: null,
  token: "t",
  ...patch,
});

describe("go live", () => {
  const now = Date.parse("2026-01-02T12:00:00Z");

  it("ticks only the same job ones that are on, by handover key", () => {
    const others = [
      other({ id: null, entityId: "automation.yaml_one" }),
      other({ id: "2", match: "unsure" }),
      other({ id: "3", match: "button" }),
      other({ id: "4", state: "off" }),
    ];
    expect(defaultStandDown(row({ others }))).toEqual(["automation.yaml_one"]);
  });

  it("puts a live row nobody handed over, next to the same job, in its own group", () => {
    const conflict = row({ status: "live", others: [other({})] });
    const handed = row({ status: "live", others: [other({})], handedOver: { at: "2026-01-01T12:00:00Z", stoodDown: [] } });
    expect([bothOn(conflict), bothOn(handed)]).toEqual([true, false]);
    const rows = [handed, row({}), conflict, row({ status: "interrupted" })];
    expect(groupRows(rows).map((g) => g.key)).toEqual(["interrupted", "both", "ready", "live"]);
    expect(liveSummary(rows)).toEqual({ total: 4, live: 2, interrupted: 1 });
  });

  it("lists rooms with nothing in the way first, and warns that both will be on", () => {
    const cell = (areaName: string, controlledBy: RecipeCell["controlledBy"] = []) =>
      ({ areaName, controlledBy, recipe: "motion_lights", status: "ready", actionable: true }) as unknown as RecipeCell;
    const taken = cell("Attic", [{ entityId: "automation.mine", name: "Mine" }]);
    const fit = installable([taken, cell("Study"), cell("Hall")]);
    expect(fit.map((c) => c.areaName)).toEqual(["Hall", "Study", "Attic"]);
    expect(installFact(taken)).toBe("Yours now: Mine. Both will be on after installing. Then press Resolve here.");
  });

  it("says the most useful fact in words", () => {
    expect(factLine(row({ others: [other({})] }))).toBe("Yours now: Mine");
    expect(factLine(row({ others: [other({ state: "off" })] }))).toBe("Nothing else controls these lights");
    expect(factLine(row({ status: "live" }), now)).toBe("Hasn't run yet.");
    const live = row({ status: "live", lastRun: "2026-01-02T11:55:00Z", handedOver: { at: "2025-12-31T12:00:00Z", stoodDown: [] } });
    expect(factLine(live, now)).toBe("Last ran 5 minutes ago. Handed over 2 days ago.");
    expect(ago("2026-01-02T11:00:00Z", now)).toBe("1 hour ago");
  });
});
