// What the model is given and how its answer is read, over an invented house.

import { OPENABLE_COVERS } from "../../shared/automation-drafts.ts";
import { describe, expect, it } from "vitest";

import { buildMockRegistry } from "../../scripts/mock-ha-core.ts";
import { DRAFT_SERVICES } from "../../shared/automation-drafts.ts";
import { buildHierarchy } from "../model/hierarchy.ts";
import { draftPrompt, draftRequestInput, readDraftAnswer } from "./automation-draft.ts";

const SENT = new Set(["binary_sensor.draft_window", "light.draft_lamp"]);
const good = {
  alias: "Study window",
  triggers: [{ type: "state", entityId: "binary_sensor.draft_window", to: "on" }],
  conditions: [],
  actions: [{ type: "service", service: "light.turn_on", entityId: "light.draft_lamp", data: {} }],
};
const read = (value: unknown) => readDraftAnswer(typeof value === "string" ? value : JSON.stringify(value), SENT);

describe("readDraftAnswer", () => {
  it("takes one object, plain or in one fence, and sets the rest itself", () => {
    for (const text of [JSON.stringify(good), `\`\`\`json\n${JSON.stringify(good)}\n\`\`\``])
      expect(readDraftAnswer(text, SENT)).toEqual({ ok: true, draft: { version: 1, ...good, enabled: false, expected: null } });
  });

  it("passes a refusal on as the model's", () => {
    expect(read({ refused: "There is no such thing here." })).toEqual({ ok: false, by: "model", reason: "There is no such thing here." });
  });

  it.each([
    ["prose", `Here it is: ${JSON.stringify(good)}`],
    ["two objects", `${JSON.stringify(good)}\n${JSON.stringify(good)}`],
    ["a list", [good]],
    ["too long", `${JSON.stringify(good)}${" ".repeat(20_001)}`],
    ["an extra key", { ...good, note: "x" }],
    ["a missing key", { alias: "A", triggers: good.triggers, actions: good.actions }],
    ["enabled supplied", { ...good, enabled: true }],
    ["expected supplied", { ...good, expected: "a".repeat(64) }],
    ["a template", { ...good, alias: "{{ states('lock.door') }}" }],
    ["a scene", { ...good, actions: [{ type: "service", service: "scene.turn_on", entityId: "scene.all", data: {} }] }],
    ["a long refusal", { refused: "x".repeat(301) }],
    ["a refusal beside a draft", { ...good, refused: "no" }],
  ])("refuses the whole draft: %s", (_, value) => {
    expect(read(value)).toMatchObject({ ok: false, by: "taxis" });
  });

  it("refuses an entity that wasn't sent, wherever it is", () => {
    const invented = "light.invented";
    for (const value of [
      { ...good, actions: [...good.actions, { ...good.actions[0], entityId: invented }] },
      { ...good, triggers: [{ type: "state", entityId: invented, to: "on" }] },
      { ...good, conditions: [{ type: "state", entityId: invented, state: "on" }] },
    ])
      expect(read(value)).toEqual({ ok: false, by: "taxis", reason: `The AI used ${invented}, which wasn't in what was sent.` });
  });
});

describe("draftPrompt", () => {
  const house = () => {
    const home = buildMockRegistry();
    for (let i = 0; i < 130; i++) home.entities.push({ entity_id: `light.many_${String(i).padStart(3, "0")}`, platform: "demo", area_id: "study" });
    return buildHierarchy(home, "");
  };

  it("sends at most 120, by domain then id, and says how many were left out", () => {
    const h = house();
    const made = draftPrompt({ description: "lights", rooms: ["study"], entities: h.entities }, (t) => t);
    const ids = [...made.sentIds];
    expect(ids).toHaveLength(120);
    expect(ids).toEqual([...ids].sort((a, b) => a.split(".")[0].localeCompare(b.split(".")[0]) || (a < b ? -1 : 1)));
    expect(made.leftOut).toBeGreaterThanOrEqual(10);
  });

  it("names every service, and redacts before anything is shown", () => {
    const h = house();
    const made = draftPrompt({ description: "use my-secret-token", rooms: ["study"], entities: h.entities }, (t) =>
      t.replaceAll("my-secret-token", "[redacted]"),
    );
    for (const service of Object.keys(DRAFT_SERVICES)) expect(made.system).toContain(`${service}:`);
    expect(made.content).toContain("use [redacted]");
    expect(made.content).not.toContain("my-secret-token");
  });

  it("takes 1 to 500 characters and 1 to 3 known rooms", () => {
    const areas = { a: 1, b: 1, c: 1, d: 1 };
    expect(draftRequestInput({ description: "  x  ", areaIds: ["a"] }, areas)).toEqual({ description: "x", areaIds: ["a"] });
    for (const [description, areaIds] of [
      ["  ", ["a"]],
      ["x".repeat(501), ["a"]],
      ["x", []],
      ["x", ["a", "b", "c", "d"]],
      ["x", ["a", "a"]],
      ["x", ["nowhere"]],
    ])
      expect(draftRequestInput({ description, areaIds }, areas)).toBeNull();
  });
});

describe("what the model is told", () => {
  const lamp = (name: string) => ({
    "light.a": { entityId: "light.a", name, domain: "light", areaId: "study", disabled: false, hidden: false } as never,
  });

  it("says which covers can be opened, from the list the check uses", () => {
    const { system } = draftPrompt({ description: "x", rooms: [], entities: {} }, (t) => t);
    expect(system).toContain(`only work for a cover whose deviceClass is one of: ${[...OPENABLE_COVERS].join(", ")}.`);
    expect(system).toContain('answer {"refused"');
  });

  it("cuts an entity name to 80 characters", () => {
    const { content } = draftPrompt({ description: "x", rooms: ["study"], entities: lamp("λ".repeat(200)) }, (t) => t);
    expect(content).toContain(`"name":"${"λ".repeat(80)}",`);
  });
});

it("strips line breaks and direction marks from the model's own refusal", () => {
  const read = (refused: string) => readDraftAnswer(JSON.stringify({ refused }), new Set());
  expect(read("No.\nTaxis says:\u202Eyes\u0007")).toEqual({ ok: false, by: "model", reason: "No. Taxis says: yes" });
  expect(read("\u200B\n")).toMatchObject({ by: "taxis" });
});
