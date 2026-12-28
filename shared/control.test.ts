import { describe, expect, it } from "vitest";

import { controlCalls, type ControlEntity, type ControlIntent } from "./control.ts";

const entity = (domain: string, disabled = false): ControlEntity => ({ domain, disabled });
const HOME: Record<string, ControlEntity> = {
  "automation.a": entity("automation"),
  "automation.b": entity("automation"),
  "automation.disabled": entity("automation", true),
  "light.a": entity("light"),
  "switch.a": entity("switch"),
  "lock.a": entity("lock"),
  "cover.a": entity("cover"),
  "scene.a": entity("scene"),
  "script.a": entity("script"),
};

const plan = (intent: ControlIntent, entityIds: string[]) => controlCalls({ intent, entityIds }, HOME);

describe("controlCalls", () => {
  it("switches automations on, and off with stop_actions", () => {
    const entityIds = ["automation.a", "automation.b"];
    expect(plan("on", entityIds)).toEqual({ ok: true, calls: [{ domain: "automation", service: "turn_on", entityIds }] });
    expect(plan("off", entityIds)).toEqual({ ok: true, calls: [{ domain: "automation", service: "turn_off", entityIds, data: { stop_actions: true } }] });
  });

  it("calls in hundreds", () => {
    const ids = Array.from({ length: 250 }, (_, i) => `automation.n${i}`);
    const made = controlCalls({ intent: "on", entityIds: ids }, Object.fromEntries(ids.map((id) => [id, entity("automation")])));
    expect(made.ok && made.calls.map((c) => c.entityIds.length)).toEqual([100, 100, 50]);
    expect(made.ok && made.calls.flatMap((c) => c.entityIds)).toEqual(ids);
  });

  it.each([
    [[]],
    [["automation.gone"]],
    [["automation.disabled"]],
    [["light.a"]],
    [["switch.a"]],
    [["lock.a"]],
    [["cover.a"]],
    [["scene.a"]],
    [["script.a"]],
    [["automation.a", "light.a"]],
  ])("refuses %j", (ids) => {
    for (const intent of ["on", "off"] as const) expect(plan(intent, ids)).toMatchObject({ ok: false, error: expect.stringMatching(/\.$/) });
  });
});
