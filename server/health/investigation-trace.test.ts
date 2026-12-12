import { describe, expect, it, vi } from "vitest";
import { assertAutomationTracePayload } from "../ha/trace-commands.ts";
import { buildHierarchy, type RawRegistry } from "../model/hierarchy.ts";
import { inspectInvestigationTrace, type ActiveTraceTarget } from "./investigation-trace.ts";

const entity = "automation.demo_corridor_lights";
const input = "binary_sensor.demo_corridor_contact";
const alternate = "binary_sensor.demo_other_contact";
const lamp = "light.demo_corridor";
const itemId = "demo-corridor";
const now = "2026-03-05T13:15:00.000Z";
const start = "2026-03-05T13:04:05.123456+00:00";
const finish = "2026-03-05T13:04:08.123456+00:00";
const earlier = "2026-03-04T13:04:05.123456+00:00";
const newest = "a".repeat(32);
const older = "b".repeat(32);
const sentinel = "unrelated-trace-secret";
const trigger = (entityId: string | string[]) => ({ trigger: "state", entity_id: entityId });
const condition = { condition: "state", entity_id: input, state: "on" };
const action = { action: "light.turn_on", target: { entity_id: lamp } };
const config = { triggers: [trigger(input), trigger(alternate)], conditions: [condition], actions: [action], variables: { private: sentinel } };
const run = (runId = newest, script = "finished", started = start) => ({
  domain: "automation",
  item_id: itemId,
  run_id: runId,
  timestamp: { start: started, finish },
  script_execution: script,
});
const record = (path: string, result?: Record<string, unknown>, at = start) => [{ path, timestamp: at, result, changed_variables: { private: sentinel } }];
const commandStep = (path = "action/0", entityId = lamp) => record(path, { params: { domain: "light", service: "turn_on", target: { entity_id: entityId } } });

function fixture(list: unknown, detail?: unknown) {
  const raw: RawRegistry = {
    config: {},
    areas: [],
    devices: [],
    floors: [],
    entities: [],
    labels: [],
    states: [{ entity_id: entity, state: "on", attributes: { id: itemId } }, ...[input, alternate, lamp].map((entity_id) => ({ entity_id, state: "off" }))],
  };
  const command = vi.fn(async (type: string, payload: Record<string, unknown> = {}) => {
    if (type !== "trace/list" && type !== "trace/get") throw new Error("Unexpected background read");
    assertAutomationTracePayload(type, payload);
    return type === "trace/list" ? list : detail;
  });
  const write = vi.fn();
  const ha = { command: command as unknown as NonNullable<Parameters<typeof inspectInvestigationTrace>[0]["ha"]>["command"], write };
  const io = { clock: () => Date.parse(now), redact: (value: string) => value, ha };
  const source = () => ({ raw, live: buildHierarchy(raw, now) });
  const target: ActiveTraceTarget = {
    kind: "active",
    automation: { kind: "entity", type: "automations", id: entity, label: "Demo corridor lights" },
    itemId,
    input,
    role: "trigger",
  };
  return {
    command,
    write,
    raw,
    target,
    inspect: (changed: Partial<ActiveTraceTarget> = {}, valid = () => true) => inspectInvestigationTrace(io, source(), { ...target, ...changed }, valid),
  };
}

describe("bounded Home investigation trace verification", () => {
  it("examines the newest run once and projects only a date and a verified top-level stop", async () => {
    const latest = run(newest, "failed_conditions");
    const trace = {
      ...latest,
      config,
      context: { owner: sentinel },
      trace: { "trigger/0": record("trigger/0"), "condition/0": record("condition/0", { result: false, state: sentinel }) },
    };
    const t = fixture([run(older, "finished", earlier), latest], trace);
    const result = await t.inspect();
    expect(result).toEqual({ kind: "retained", automation: t.target.automation, startedAt: "2026-03-05T13:04:05.123Z", observation: "condition-blocked" });
    expect(JSON.stringify(result)).not.toMatch(/unrelated-trace-secret|demo-corridor|trace\/|changed_variables/);
    expect(t.command.mock.calls).toEqual([
      ["trace/list", { domain: "automation", item_id: itemId }],
      ["trace/get", { domain: "automation", item_id: itemId, run_id: newest }],
    ]);
    expect(t.write).not.toHaveBeenCalled();
  });

  it("does not replace a latest not-triggered trace or an unusable latest row with an older execution", async () => {
    const missed = { ...run(), not_triggered: true };
    const t = fixture([missed, run(older, "finished", earlier)], { ...missed, config, trace: {} });
    expect(await t.inspect()).toMatchObject({ kind: "retained", observation: "not-triggered" });
    for (const invalid of [
      { ...run(), run_id: "invalid" },
      { ...run(), timestamp: { start, finish: "invalid" } },
      { ...run(), item_id: "demo-other" },
      { ...run(), timestamp: { start: "wrong", finish } },
    ]) {
      const bad = fixture([run(older, "finished", earlier), invalid]);
      expect(await bad.inspect()).toMatchObject({ kind: "unavailable" });
      expect(bad.command).toHaveBeenCalledTimes(1);
    }
    const tied = fixture([run(), run(older)]);
    expect(await tied.inspect()).toMatchObject({ kind: "unavailable" });
    expect(tied.command).toHaveBeenCalledTimes(1);
  });

  it("does not claim that a skipped branch sent a command or that a different trigger was the linked one", async () => {
    const header = run();
    const traced = (trace: Record<string, unknown>, savedConfig: unknown = config) => fixture([header], { ...header, config: savedConfig, trace });
    const different = traced({ "trigger/1": record("trigger/1"), "action/0": commandStep() });
    expect(await different.inspect()).toMatchObject({ observation: "other-trigger" });
    const shared = traced({ "trigger/0": record("trigger/0"), "action/0": commandStep() }, { ...config, triggers: [trigger([input, alternate])] });
    expect(await shared.inspect()).toMatchObject({ observation: "step-unconfirmed" });
    const branch = {
      ...config,
      actions: [
        { choose: [{ conditions: [condition], sequence: [action] }], default: [{ action: "light.turn_on", target: { entity_id: "light.demo_other" } }] },
      ],
    };
    const skipped = traced(
      { "action/0": record("action/0", { choice: "default" }), "action/0/default/0": commandStep("action/0/default/0", "light.demo_other") },
      branch,
    );
    expect(await skipped.inspect({ role: "target", input: lamp })).toMatchObject({ observation: "step-unconfirmed" });
    const branchCommand = "action/0/choose/0/sequence/0";
    const contradictory = traced({ "action/0": record("action/0", { choice: "default" }), [branchCommand]: commandStep(branchCommand) }, branch);
    expect(await contradictory.inspect({ role: "target", input: lamp })).toMatchObject({ observation: "step-unconfirmed" });
    const selected = traced({ "action/0": record("action/0", { choice: 0 }), [branchCommand]: commandStep(branchCommand) }, branch);
    expect(await selected.inspect({ role: "target", input: lamp })).toMatchObject({ observation: "command-reached" });
    const reached = traced({ "action/0": commandStep() });
    expect(await reached.inspect({ role: "target", input: lamp })).toMatchObject({ observation: "command-reached" });
    const nestedFalse = traced({ "action/0/choose/0/conditions/0": record("action/0/choose/0/conditions/0", { result: false }) }, branch);
    expect(await nestedFalse.inspect({ role: "condition" })).toMatchObject({ observation: "condition-false" });
  });

  it("does not finish a request after invalidation and verifies full returned run identity", async () => {
    const t = fixture([run()], { ...run(), config, trace: {} });
    const pending = t.inspect({}, () => t.command.mock.calls.length === 0);
    expect(await pending).toMatchObject({ kind: "unavailable" });
    expect(t.command).toHaveBeenCalledTimes(1);
    const detail = { ...run(), timestamp: { start: "2026-03-05T13:04:05.123457+00:00", finish }, config, trace: {} };
    const mismatched = fixture([run()], detail);
    expect(await mismatched.inspect()).toMatchObject({ kind: "unavailable" });
    expect(mismatched.command).toHaveBeenCalledTimes(2);
  });

  it("distinguishes no runs, disabled, mismatched and duplicate automation IDs without requesting detail", async () => {
    const empty = fixture([]);
    expect(await empty.inspect()).toMatchObject({ kind: "no-runs" });
    expect(empty.command).toHaveBeenCalledTimes(1);
    const off = fixture([]);
    off.raw.states[0].state = "off";
    expect(await off.inspect()).toMatchObject({ kind: "disabled" });
    expect(off.command).not.toHaveBeenCalled();
    const mismatch = fixture([]);
    expect(await mismatch.inspect({ itemId: "demo-other" })).toMatchObject({ kind: "unavailable" });
    mismatch.raw.states.push({ entity_id: "automation.demo_duplicate", state: "on", attributes: { id: itemId } });
    expect(await mismatch.inspect()).toMatchObject({ kind: "unavailable" });
    expect(mismatch.command).not.toHaveBeenCalled();
  });
});
