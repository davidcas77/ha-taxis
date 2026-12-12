import { describe, expect, it } from "vitest";
import type { HealthFinding } from "../../shared/health.ts";
import { groupMissingReferences, homeAssistantFindingPath } from "./health-findings.ts";

const reference = (kind: "automation" | "dashboard" | "script", id: string, entities: string[]): HealthFinding => ({
  id: `references:${kind}:${id}`,
  check: "references",
  severity: kind === "dashboard" ? "warning" : "error",
  area: kind === "automation" ? "office" : undefined,
  entity: entities[0],
  entities,
  item: { kind, id, name: id, entityId: kind === "dashboard" ? null : `${kind}.${id}` },
  title: `Missing entities in ${id}`,
  detail: `Check ${entities.join(", ")} in ${id}.`,
});

describe("homeAssistantFindingPath", () => {
  it("uses stored config IDs for editors and the dashboard URL path", () => {
    expect(homeAssistantFindingPath({ ...reference("script", "before_rename", []).item!, entityId: "script.after_rename" })).toBe(
      "/config/script/edit/before_rename",
    );
    expect(homeAssistantFindingPath(reference("dashboard", "lovelace", []).item!)).toBe("/lovelace");
    expect(homeAssistantFindingPath(reference("dashboard", "wall-panel", []).item!)).toBe("/wall-panel");
    expect(homeAssistantFindingPath(reference("dashboard", "//elsewhere.test", []).item!)).toBeNull();
    expect(homeAssistantFindingPath(reference("automation", "../repairs", []).item!)).toBeNull();
  });
});

describe("groupMissingReferences", () => {
  it("groups repeated missing entities and preserves each item's type, details, links and other missing entities", () => {
    const dashboard = reference("dashboard", "overview", ["light.replaced"]);
    const automation = reference("automation", "reading", ["light.replaced", "switch.missing"]);
    const unrelated = reference("script", "music", ["media_player.missing"]);
    const result = groupMissingReferences([dashboard, automation, unrelated]);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ entity: "light.replaced", title: "Missing light.replaced", severity: "error" });
    expect(result[0].related).toEqual([dashboard, automation]);
    expect(result[0].related?.[1]).toBe(automation);
    expect(result[1]).toBe(unrelated);
  });

  it("keeps independent groups when different entities are missing across the same items", () => {
    const dashboard = reference("dashboard", "overview", ["light.gone", "switch.gone"]);
    const script = reference("script", "music", ["light.gone"]);
    const automation = reference("automation", "reading", ["switch.gone"]);
    const unrelated = { ...dashboard, check: "conditions", id: "conditions:music:never" } satisfies HealthFinding;

    expect(groupMissingReferences([dashboard, script, automation, unrelated]).map((row) => [row.id, row.related?.map((f) => f.id)])).toEqual([
      ["missing-reference:light.gone", [dashboard.id, script.id]],
      ["missing-reference:switch.gone", [dashboard.id, automation.id]],
      [unrelated.id, undefined],
    ]);
  });

  it("does not group repeated mentions within one affected item or across inactive filters", () => {
    const visible = reference("dashboard", "overview", ["light.gone", "light.gone"]);
    expect(groupMissingReferences([visible])).toEqual([visible]);
  });
});
