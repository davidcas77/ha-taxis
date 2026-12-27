import { describe, expect, it, vi } from "vitest";
import type { HandoverActionResponse, HandoverOther, HandoverRow } from "../../shared/handover.ts";
import type { RecipeCell } from "../../shared/recipes.ts";
import { call } from "./api.ts";
import { ago, answerLost, bothOn, defaultStandDown, factLine, groupRows, installable, installFact, liveSummary, nameList } from "./go-live-data.ts";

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
    expect(installFact(taken)).toBe("Yours now: Mine. Both will be on after installing. Then review it here.");
  });

  it("prints at most five names", () => {
    const items = [..."abcdefg"].map((name) => ({ name }));
    expect(nameList(items.slice(0, 5))).toBe("a, b, c, d, e");
    expect(nameList(items)).toBe("a, b, c, d, e and 2 more");
  });

  it("does not claim nothing else controls them when there are warnings", () => {
    const warnings = ["Taxis can't see what “X” controls. Check it yourself."];
    expect(factLine(row({ warnings }))).toBe("Check the notes in the review");
    expect(factLine(row({ warnings, others: [other({ match: "button" })] }))).toBe("Check the notes in the review");
  });

  it("tells a lost answer from a refusal, as api.ts words them", async () => {
    const answer = async (fetch: () => Promise<Response>) => {
      vi.stubGlobal("fetch", fetch);
      const result = await call<HandoverActionResponse>("api/handover", { method: "POST" });
      vi.unstubAllGlobals();
      return answerLost(result);
    };
    expect(await answer(() => Promise.reject(new TypeError("network")))).toBe(true);
    expect(await answer(async () => new Response("<html>", { status: 504 }))).toBe(true);
    expect(await answer(async () => Response.json({ ok: false, error: "Refused." }, { status: 409 }))).toBe(false);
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
