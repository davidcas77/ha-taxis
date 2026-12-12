import { describe, expect, it } from "vitest";

import { evaluateNightRoute, nightRouteCases } from "./floor-plan-shadow.ts";

describe("night route shadow scenarios", () => {
  it("requests only the strip for timely dark motion or the already-open door fallback", () => {
    for (const { input } of [nightRouteCases["night entry"], nightRouteCases["door already open"]]) {
      expect(evaluateNightRoute("current", true, "none reported", input).result).toBe("Would turn on the strip");
    }
  });

  it("abstains for contact alone, late motion, pause, manual override and uncertain data", () => {
    for (const { input } of Object.values(nightRouteCases).slice(2)) {
      expect(evaluateNightRoute("file", true, "none reported", input).result).toBe("No action");
    }
  });

  it("compares revised timings and illuminance while preserving the original guardrails", () => {
    const limits = { windowSeconds: 10, luxThreshold: 10 };
    expect(evaluateNightRoute("current", true, "none reported", nightRouteCases["night entry"].input, limits)).toEqual({
      result: "No action",
      reason: "Motion arrived outside the 10-second entry window.",
    });
    expect(evaluateNightRoute("current", true, "none reported", nightRouteCases["door already open"].input, limits)).toEqual({
      result: "No action",
      reason: "The simulated route requires a valid reading below 10 lx.",
    });
    expect(evaluateNightRoute("current", true, "none reported", nightRouteCases["manual override"].input, { windowSeconds: 30, luxThreshold: 30 }).result).toBe(
      "No action",
    );
    expect(evaluateNightRoute("current", true, "possible overlap", nightRouteCases["night entry"].input, { windowSeconds: 30, luxThreshold: 30 }).result).toBe(
      "Compare existing rule",
    );
  });

  it("holds for unresolved links or stale plans and distinguishes likely overlaps from incomplete coverage", () => {
    const { input } = nightRouteCases["night entry"];
    expect(evaluateNightRoute("stale", true, "none reported", input).result).toBe("No action");
    expect(evaluateNightRoute("unavailable", true, "none reported", input).result).toBe("No action");
    expect(evaluateNightRoute("current", false, "none reported", input).result).toBe("No action");
    expect(evaluateNightRoute("current", true, "unchecked", input).result).toBe("Review existing rules");
    expect(evaluateNightRoute("current", true, "unknown", input).result).toBe("Review existing rules");
    expect(evaluateNightRoute("current", true, "possible overlap", input).result).toBe("Compare existing rule");
  });
});
