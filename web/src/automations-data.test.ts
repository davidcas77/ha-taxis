import { describe, expect, it } from "vitest";
import type { HandoverOther, HandoverRow } from "../../shared/handover.ts";
import type { HealthFinding } from "../../shared/health/types.ts";
import type { Change, EntityItem, Hierarchy } from "../../shared/types.ts";
import { automationRows, controlsText, filterRows, groupAutomations, whoseIs, type AutomationFacts } from "./automations-data.ts";

const entity = (entityId: string, over: Partial<EntityItem> = {}) =>
  ({ entityId, name: entityId.split(".")[1], domain: entityId.split(".")[0], state: "on", areaId: null, disabled: false, ...over }) as EntityItem;
const house = (...entities: EntityItem[]) =>
  ({ entities: Object.fromEntries(entities.map((e) => [e.entityId, e])), areas: { study: { id: "study", name: "Study" } } }) as unknown as Hierarchy;
const facts = (over: Partial<AutomationFacts> = {}): AutomationFacts => ({
  handover: [],
  handoverLoading: false,
  outOfDate: new Set(),
  controls: {},
  controlsFailed: false,
  findings: null,
  changes: [],
  ...over,
});
const TAXIS = "taxis_motion_lights_study";
const other = (state: HandoverOther["state"] = "on") =>
  ({ id: "mine", entityId: "automation.mine", name: "My motion", match: "same-job", state }) as HandoverOther;
const handover = (over: Partial<HandoverRow> = {}) =>
  ({
    automationId: TAXIS,
    entityId: "automation.taxis",
    name: "Study motion lights",
    areaId: "study",
    areaName: "Study",
    status: "ready",
    lastRun: null,
    outputs: [{ entityId: "light.study", name: "Study lamp" }],
    others: [],
    blockers: [],
    handedOver: null,
    ...over,
  }) as HandoverRow;
const taxis = (state = "off") => entity("automation.taxis", { automationId: TAXIS, state });
const one = (h: Hierarchy, over: Partial<AutomationFacts> = {}, id = "automation.taxis") => automationRows(h, facts(over)).find((r) => r.entityId === id)!;

describe("automationRows", () => {
  it("says whose each one is from its config id", () => {
    expect([TAXIS, "taxis_buttons_ab", "taxis_draft_0123456789abcdef", "1700000000001", null].map(whoseIs)).toEqual([
      "taxis",
      "button",
      "described",
      "yours",
      "yours",
    ]);
  });

  it("lists only automations, and never calls unknown on or off", () => {
    const h = house(
      entity("light.a"),
      entity("automation.on"),
      entity("automation.off", { state: "off" }),
      entity("automation.disabled", { state: null, disabled: true }),
      entity("automation.gone", { state: "unavailable" }),
      entity("automation.unread", { state: null }),
      entity("automation.restored", { state: "off", restored: true }),
    );
    const rows = automationRows(h, facts());
    expect(Object.fromEntries(rows.map((r) => [r.name, `${r.state}/${r.group}`]))).toEqual({
      on: "on/on",
      off: "off/off",
      disabled: "off/off",
      gone: "unknown/attention",
      unread: "unknown/attention",
      restored: "unknown/attention",
    });
    expect(groupAutomations(rows).map((g) => [g.key, g.rows.length])).toEqual([
      ["attention", 3],
      ["on", 1],
      ["off", 2],
    ]);
  });

  it("takes attention from the hand-over, the recipes and Health", () => {
    const h = house(taxis(), entity("automation.mine"));
    const attention = (row: HandoverRow, state = "off") => one(house(taxis(state), entity("automation.mine")), { handover: [row] }).attention;
    expect(attention(handover())).toBeNull();
    expect(attention(handover({ status: "interrupted" }))).toBe("Switching it over stopped halfway.");
    expect(attention(handover({ status: "blocked", blockers: ["A helper is missing."] }))).toBe("Taxis can't switch it over yet. A helper is missing.");
    expect(one(h, { outOfDate: new Set([TAXIS]) }).attention).toBe("It is out of date. Update it under Ready-made.");
    const finding = (severity: HealthFinding["severity"]) =>
      [{ severity, title: "It runs at every restart", item: { kind: "automation", id: "mine", entityId: "automation.mine", name: "" } }] as HealthFinding[];
    expect(one(h, { findings: finding("warning") }, "automation.mine").attention).toBe("Health found a problem: It runs at every restart.");
    expect(one(h, { findings: finding("info") }, "automation.mine").attention).toBeNull();
  });

  it("flags both of two that do the same job while both are on", () => {
    const h = house(taxis("on"), entity("automation.mine"));
    const rows = [handover({ status: "live", others: [other()] })];
    expect(one(h, { handover: rows }).attention).toBe("It and your own “My motion” are both on for the same job.");
    expect(one(h, { handover: rows }, "automation.mine").attention).toBe("It and “Study motion lights” from Taxis are both on for the same job.");
    const off = [handover({ status: "live", others: [other("off")] })];
    expect(automationRows(h, facts({ handover: off })).map((r) => r.attention)).toEqual([null, null]);
  });

  it("offers what Go live would", () => {
    const action = (state: string, row: HandoverRow) => one(house(taxis(state)), { handover: [row] }).action?.kind ?? null;
    expect(action("off", handover())).toBe("go-live");
    expect(action("unavailable", handover())).toBeNull();
    expect(action("off", handover({ status: "blocked" }))).toBeNull();
    expect(action("on", handover({ status: "live" }))).toBe("hand-back");
    expect(action("on", handover({ status: "interrupted" }))).toBe("hand-back");
    expect(action("on", handover({ status: "live", others: [other()] }))).toBe("resolve");
  });

  it("says what it controls only when that is known", () => {
    const h = house(taxis(), entity("automation.mine"), entity("light.a", { name: "Lamp" }), entity("automation.b", { automationId: "taxis_buttons_x" }));
    const controls = (over: Partial<AutomationFacts>, id: string) => controlsText(one(h, over, id).controls);
    expect(controls({ controls: null }, "automation.mine")).toBe("Checking…");
    expect(controls({ controls: null, controlsFailed: true }, "automation.mine")).toBe("Taxis can't tell");
    expect(controls({ controls: {} }, "automation.mine")).toBe("Taxis can't tell");
    expect(controls({ controls: { "automation.mine": ["light.a", "b", "c", "d", "e"] } }, "automation.mine")).toBe("Lamp, b, c and 2 more");
    expect(controls({ handover: null, handoverLoading: true }, "automation.taxis")).toBe("Checking…");
    expect(controls({ handover: null }, "automation.taxis")).toBe("Taxis can't tell");
    expect(controls({ handover: [handover()] }, "automation.taxis")).toBe("Study lamp");
    expect(controls({}, "automation.b")).toBe("Taxis can't tell");
  });

  it("marks a waiting change and filters by search, area and whose", () => {
    const h = house(taxis(), entity("automation.mine"));
    const changes = [{ kind: "automation", targetId: TAXIS }] as Change[];
    const rows = automationRows(h, facts({ handover: [handover()], changes }));
    expect(rows.map((r) => r.waiting)).toEqual([false, true]);
    const names = (query: string, areas: string[], whose: "yours" | "") => filterRows(rows, query, new Set(areas), whose).map((r) => r.name);
    expect(names("stud", [], "")).toEqual(["taxis"]);
    expect(names("", [""], "")).toEqual(["mine"]);
    expect(names("", [], "yours")).toEqual(["mine"]);
  });

  it("builds 300 automations in a large home quickly", () => {
    const entities = Array.from({ length: 5560 }, (_, i) =>
      i < 300 ? entity(`automation.a${i}`, { automationId: i % 2 ? `taxis_x_${i}` : String(i) }) : entity(`light.l${i}`),
    );
    const h = house(...entities);
    const rows = Array.from({ length: 150 }, (_, i) =>
      handover({ automationId: `taxis_x_${i * 2 + 1}`, entityId: `automation.a${i * 2 + 1}`, status: "live", others: [other()] }),
    );
    const findings = Array.from({ length: 500 }, (_, i) => ({ severity: "warning", title: "x", entity: `automation.a${i}` })) as HealthFinding[];
    const start = performance.now();
    const built = automationRows(h, facts({ handover: rows, findings }));
    const ms = performance.now() - start;
    console.log(`automation rows: ${built.length} in ${ms.toFixed(1)} ms`);
    expect(built).toHaveLength(300);
    expect(ms).toBeLessThan(500);
  });
});
