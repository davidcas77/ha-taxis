import { afterEach, describe, expect, it, vi } from "vitest";

import { buildMockRegistry } from "../../scripts/mock-ha-core.ts";
import { testStore } from "../ai/test-store.ts";
import { createApp } from "../app.ts";
import { applyHistory } from "../changes/history.ts";
import { changeStore } from "../changes/store.ts";
import { fakeHa } from "../references/fake-ha.ts";
import { settingsStore } from "../settings.ts";
import { HaRest } from "./rest.ts";
import { assertReadCommand, assertWriteCommand } from "./socket.ts";

const TOKEN = "private_example_token";
const ITEM = "fixture_reading_lamp";
const AUTOMATION = "automation.fixture_reading_lamp";
const SENSOR = "sensor.fixture_illuminance";
const KITCHEN_LUX = "sensor.kitchen_illuminance";
const MOTION = "binary_sensor.fixture_motion";
const LAMP = "light.fixture_reading_pair";
const SECOND_LAMP = "light.fixture_desk_pair";
const ID = "a".repeat(32);
const MANUAL = "b".repeat(32);
const UNRETAINED = "c".repeat(32);
const MISSED = "d".repeat(32);
const PATH = `/api/automation-explanation/${AUTOMATION}`;
const COMPARE = `${PATH}/runs/${ID}/compare-lux`;
const TIME = "2026-03-05T13:04:05.123456+00:00";
const LATER = "2026-03-05T13:04:06.123456+00:00";
const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function setup(options: { list?: unknown; get?: unknown; commandError?: string; omitId?: boolean; duplicateId?: boolean } = {}) {
  const { store, close } = testStore();
  cleanups.push(close);
  const home = buildMockRegistry();
  home.states.push(
    { entity_id: AUTOMATION, state: "on", attributes: options.omitId ? {} : { id: ITEM } },
    { entity_id: SENSOR, state: "98", attributes: { device_class: "illuminance", unit_of_measurement: "lx" } },
    { entity_id: MOTION, state: "on", attributes: { device_class: "motion" } },
    { entity_id: LAMP, state: "on", attributes: {} },
    { entity_id: SECOND_LAMP, state: "off", attributes: {} },
  );
  if (options.duplicateId) home.states.push({ entity_id: "automation.second_fixture", state: "off", attributes: { id: ITEM } });
  home.automations[ITEM] = {
    alias: "do_not_return_alias",
    triggers: [{ trigger: "state", entity_id: MOTION, id: "do_not_return_trigger_id" }],
    conditions: [{ condition: "numeric_state", entity_id: SENSOR, below: 12 }],
    actions: [{ action: "light.turn_on", target: { entity_id: [LAMP] }, data: { private: TOKEN } }],
    variables: { private: "do_not_return_configuration_variables" },
  };
  const fake = fakeHa(home);
  const fetchHistory = vi.fn<typeof fetch>(async () => Response.json([]));
  const recorder = new HaRest("http://mock.test/api", TOKEN, fetchHistory);
  const commands = vi.fn((type: string, _payload?: Record<string, unknown>) => {
    if (options.commandError) throw Object.assign(new Error(`do_not_return_upstream_error ${TOKEN}`), { code: options.commandError });
    return type === "trace/list" ? (options.list ?? []) : options.get;
  });
  const command = fake.ha.command;
  fake.ha.command = async <T>(type: string, payload: Record<string, unknown> = {}) => {
    if (type !== "trace/list" && type !== "trace/get") return command<T>(type, payload);
    assertReadCommand(type, payload);
    return commands(type, payload) as T;
  };
  const app = createApp({
    mode: "dev",
    version: "test",
    target: { ok: true, target: { wsUrl: "ws://ha.test/api/websocket", restUrl: "http://ha.test/api", token: TOKEN, mode: "dev" } },
    ha: fake.ha,
    rest: { get: fake.api.get.bind(fake.api), post: fake.api.post.bind(fake.api), request: recorder.request.bind(recorder) },
    homeAssistantWrites: false,
    db: store.db,
    settings: settingsStore(store.db),
    changes: changeStore(store.db),
    history: applyHistory(store.db),
    clock: Date.now,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    webRoot: null,
  });
  return { app, fake, commands, fetchHistory };
}

function run(id = ID, scriptExecution = "finished") {
  return {
    domain: "automation",
    item_id: ITEM,
    run_id: id,
    timestamp: { start: TIME, finish: LATER },
    state: "stopped",
    script_execution: scriptExecution,
  };
}

function step(path: string, result?: Record<string, unknown>, extras = {}) {
  return [{ path, timestamp: TIME, result, changed_variables: { private: "do_not_return_step_variables" }, ...extras }];
}

function expectSafe(body: unknown) {
  expect(JSON.stringify(body)).not.toMatch(/do_not_return|private_example_token|changed_variables|service_data|blueprint_inputs/);
}

describe("retained automation trace and configuration routes", () => {
  it("explains a failed historical reading using the run config and reports the separate current config", async () => {
    const retained = run(ID, "failed_conditions");
    const historicalCondition = { condition: "numeric_state", entity_id: [SENSOR], below: 45 };
    const detail = {
      ...retained,
      trigger: "do_not_return_trigger_description",
      config: { trigger: [{ platform: "state", entity_id: MOTION }], condition: [historicalCondition], variables: { confidential: TOKEN } },
      context: { user_id: "do_not_return_context" },
      trace: {
        "trigger/0": step("trigger/0"),
        "condition/0": step("condition/0", { result: false }),
        "condition/0/entity_id/0": step("condition/0/entity_id/0", { result: false, state: 98, wanted_state_below: 45 }),
      },
    };
    const { app, fake, commands } = setup({ list: [retained], get: detail });
    const response = await app.request(PATH);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const overview = await response.json();
    expect(overview).toMatchObject({
      ok: true,
      configuration: {
        triggers: [{ kind: "state", targets: [{ kind: "entity", id: MOTION }] }],
        conditions: [{ kind: "numeric_state", below: 12 }],
        actions: [{ service: "light.turn_on", targets: [{ kind: "entity", id: LAMP }] }],
      },
      history: { kind: "retained", runs: [{ id: ID, startedAt: "2026-03-05T13:04:05.123Z", outcome: "condition_failed" }] },
    });
    expectSafe(overview);
    expect(commands.mock.calls).toEqual([["trace/list", { domain: "automation", item_id: ITEM }]]);
    const evidence = await (await app.request(`${PATH}/runs/${ID}`)).json();
    expect(evidence).toMatchObject({
      ok: true,
      run: {
        origin: "configured",
        outcome: "condition_failed",
        limited: false,
        steps: [
          { kind: "trigger", trigger: "state", targets: [{ kind: "entity", id: MOTION }] },
          { kind: "condition", passed: false, entityId: SENSOR, reading: { value: 98, below: 45, above: null, unit: "lx" } },
        ],
      },
    });
    expectSafe(evidence);
    expect(fake.writes()).toEqual({ ws: [], rest: [] });
  });

  it("coalesces repeated single-entity conditions while retaining other conditions and multi-entity summaries", async () => {
    const retained = run();
    const single = "condition/0";
    const singleChild = `${single}/entity_id/0`;
    const combined = "condition/1";
    const combinedChild = `${combined}/entity_id/0`;
    const independent = "condition/2";
    const config = {
      conditions: [
        { condition: "numeric_state", entity_id: SENSOR, below: 45 },
        { condition: "state", entity_id: [MOTION, LAMP], state: "on" },
        { condition: "state", entity_id: SECOND_LAMP, state: "off" },
      ],
    };
    const detail = {
      ...retained,
      config,
      trace: {
        [single]: [...step(single, { result: true }), ...step(single, { result: false }, { timestamp: LATER })],
        [singleChild]: [
          ...step(singleChild, { result: true, state: 42 }),
          ...step(singleChild, { result: false, state: 60, wanted_state_below: 45 }, { timestamp: LATER }),
        ],
        [combined]: step(combined, { result: false }),
        [combinedChild]: step(combinedChild, { result: false, state: "off", wanted_state: "on" }),
        [independent]: step(independent, { result: true }),
      },
    };
    const { app } = setup({ list: [retained], get: detail });
    const body = await (await app.request(`${PATH}/runs/${ID}`)).json();
    expect(body.run.steps).toEqual([
      expect.objectContaining({ path: singleChild, passed: true, reading: { value: 42, below: 45, above: null, unit: "lx" } }),
      expect.objectContaining({ path: combined, passed: false, entityId: null }),
      expect.objectContaining({ path: combinedChild, passed: false, entityId: MOTION }),
      expect.objectContaining({ path: independent, passed: true, entityId: SECOND_LAMP }),
      expect.objectContaining({ path: singleChild, passed: false, reading: { value: 60, below: 45, above: null, unit: "lx" } }),
    ]);
  });

  it("reports selected branches, only known executed targets, and a manual or service origin", async () => {
    const retained = run(MANUAL);
    const condition = { condition: "state", entity_id: MOTION, state: "off" };
    const historicalAction = { action: "light.turn_off", target: { entity_id: ["light.old_target"] } };
    const detail = {
      ...retained,
      trigger: null,
      config: { action: [{ choose: [{ conditions: [condition], sequence: [historicalAction] }], default: [historicalAction] }] },
      blueprint_inputs: { private: "do_not_return_blueprint" },
      trace: {
        trigger: step("trigger"),
        "action/0": step("action/0", { choice: "default" }),
        "action/0/choose/0/conditions/0/entity_id/0": step("action/0/choose/0/conditions/0/entity_id/0", { result: false, state: "on", wanted_state: "off" }),
        "action/0/default/0": step("action/0/default/0", {
          params: {
            domain: "light",
            service: "turn_off",
            target: { entity_id: [LAMP, SECOND_LAMP, "light.do_not_return_unverified"] },
            service_data: { entity_id: MOTION, message: "do_not_return_message", token: TOKEN },
          },
        }),
        do_not_return_bad_path: step("do_not_return_bad_path"),
      },
    };
    const { app, fake, commands } = setup({ list: [retained], get: detail });
    const response = await app.request(`${PATH}/runs/${MANUAL}`);
    const body = await response.json();
    expect(body).toMatchObject({
      ok: true,
      run: {
        origin: "manual_or_service",
        outcome: "finished",
        limited: true,
        steps: [
          { kind: "trigger", trigger: null, targets: [] },
          { kind: "branch", branch: "default" },
          { kind: "condition", passed: false, state: { actual: "on", wanted: "off" } },
          {
            kind: "action",
            service: "light.turn_off",
            status: "sent",
            targets: [
              { kind: "entity", id: LAMP },
              { kind: "entity", id: SECOND_LAMP },
            ],
            otherTargets: true,
          },
        ],
      },
    });
    expectSafe(body);
    expect(commands.mock.calls).toEqual([
      ["trace/list", { domain: "automation", item_id: ITEM }],
      ["trace/get", { domain: "automation", item_id: ITEM, run_id: MANUAL }],
    ]);
    expect(fake.writes()).toEqual({ ws: [], rest: [] });
  });

  it("suppresses arbitrary readings and rendered service names, and does not confirm failed calls", async () => {
    const retained = run(ID, "error");
    const detail = {
      ...retained,
      error: "do_not_return_run_error",
      config: {
        conditions: [{ condition: "numeric_state", entity_id: SENSOR, value_template: "{{ do_not_return_template }}", below: 45 }],
        actions: [{ action: "light.turn_off" }, { action: "{{ do_not_return_template }}" }],
      },
      trace: {
        "condition/0/entity_id/0": step("condition/0/entity_id/0", { result: true, state: 98765 }),
        "action/0": step("action/0", { params: { domain: "light", service: "turn_off", target: { entity_id: LAMP } } }, { error: "do_not_return_step_error" }),
        "action/1": step("action/1", { params: { domain: "notify", service: "do_not_return_service" } }),
      },
    };
    const { app } = setup({ list: [retained], get: detail });
    const evidence = await (await app.request(`${PATH}/runs/${ID}`)).json();
    expect(evidence).toMatchObject({
      ok: true,
      run: {
        origin: "unknown",
        outcome: "error",
        limited: true,
        steps: [
          { kind: "condition", reading: null },
          { kind: "action", status: "error" },
        ],
      },
    });
    expectSafe(evidence);
    expect(JSON.stringify(evidence)).not.toContain("98765");
  });

  it("keeps unavailable and empty history distinct and never calls detail for unknown or unretained IDs", async () => {
    const denied = setup({ commandError: "unauthorized" });
    const blocked = await (await denied.app.request(PATH)).json();
    expect(blocked).toMatchObject({
      ok: true,
      configuration: expect.any(Object),
      history: { kind: "unavailable", reason: expect.stringContaining("did not grant access") },
    });
    expectSafe(blocked);
    const absent = setup({ list: [] });
    expect(await (await absent.app.request(PATH)).json()).toMatchObject({ ok: true, history: { kind: "retained", runs: [] } });
    const { app, commands, fake } = setup({ list: [run(), { ...run(UNRETAINED), item_id: "another_fixture" }] });
    for (const entity of ["script.fixture_reading_lamp", "automation.unknown", "automation.__proto__"]) {
      expect((await app.request(`/api/automation-explanation/${entity}`)).status).toBe(404);
    }
    expect((await app.request(`${PATH}/runs/not-a-run`)).status).toBe(404);
    expect(commands).not.toHaveBeenCalled();
    expect((await app.request(`${PATH}/runs/${UNRETAINED}`)).status).toBe(404);
    expect(commands.mock.calls).toEqual([["trace/list", { domain: "automation", item_id: ITEM }]]);
    expect((await app.request(PATH, { method: "POST", headers: { "X-Taxis-Request": "1" } })).status).toBe(404);
    expect(fake.writes()).toEqual({ ws: [], rest: [] });
  });

  it("checks config identity, skips ambiguous or missing IDs, and labels a missed trigger without assuming a manual origin", async () => {
    for (const options of [{ omitId: true }, { duplicateId: true }]) {
      const { app, commands } = setup(options);
      expect(await (await app.request(PATH)).json()).toMatchObject({
        ok: true,
        history: { kind: "unavailable", reason: expect.stringContaining("unique trace ID") },
      });
      expect(commands).not.toHaveBeenCalled();
    }
    const invalid = setup({ list: [run()], get: { ...run(), item_id: "different_fixture" } });
    expect((await invalid.app.request(`${PATH}/runs/${ID}`)).status).toBe(502);
    const summary = { ...run(MISSED, "not_triggered"), not_triggered: true };
    const missed = setup({ list: [summary], get: { ...summary, trigger: null, trace: { "trigger/0": step("trigger/0") } } });
    expect(await (await missed.app.request(`${PATH}/runs/${MISSED}`)).json()).toMatchObject({
      ok: true,
      run: { origin: "unknown", outcome: "not_triggered", steps: [{ kind: "trigger", fired: false }] },
    });
  });

  it("permits only the two narrow automation trace reads at the socket", () => {
    const scope = { domain: "automation", item_id: ITEM };
    expect(() => assertReadCommand("trace/list", scope)).not.toThrow();
    expect(() => assertReadCommand("trace/get", { ...scope, run_id: ID })).not.toThrow();
    for (const payload of [{}, { ...scope, domain: "script" }, { ...scope, item_id: "../other" }, { ...scope, limit: 1 }]) {
      expect(() => assertReadCommand("trace/list", payload)).toThrow(/specific automation/);
    }
    for (const payload of [scope, { ...scope, run_id: ID, id: 33 }, { ...scope, run_id: ID.toUpperCase() }]) {
      expect(() => assertReadCommand("trace/get", payload)).toThrow(/specific automation/);
    }
    expect(() => assertReadCommand("trace/contexts", scope)).toThrow();
    expect(() => assertWriteCommand("trace/get", { ...scope, run_id: ID })).toThrow();
    expect(() => assertWriteCommand("trace/debug/continue", scope)).toThrow();
  });
});

describe("retained brightness condition comparison", () => {
  const leaf = "condition/0/entity_id/0";
  const at = "2026-03-05T13:04:05.123Z";
  const query = new URLSearchParams({ sensor: KITCHEN_LUX, step: leaf, at });
  const headers = { "X-Taxis-Request": "1" };
  const detail = (condition: Record<string, unknown> = {}, records = step(leaf, { result: false, state: 89 })) => ({
    ...run(ID, "failed_conditions"),
    config: {
      conditions: [{ condition: "numeric_state", entity_id: SENSOR, below: 50, ...condition }],
      actions: [{ action: "light.turn_on", target: { entity_id: "light.kitchen_main" } }],
    },
    trace: { [leaf]: records },
  });
  const get = (app: ReturnType<typeof setup>["app"], path = COMPARE, params = query) => app.request(path + "?" + params, { headers });
  const recorded = (state: string) => ({
    entity_id: KITCHEN_LUX,
    state,
    last_updated: "2026-03-05T13:04:00.000Z",
    attributes: { device_class: "illuminance", unit_of_measurement: "lx", private: TOKEN },
  });

  it("uses the retained trace threshold and projects only a candidate reading and the condition result", async () => {
    const { app, fake, fetchHistory, commands } = setup({ list: [run()], get: detail() });
    const evidence = await (await app.request(`${PATH}/runs/${ID}`)).json();
    expect(evidence.run).toMatchObject({
      lightingAreaId: "kitchen",
      steps: [{ path: leaf, canCompareLux: true, reading: { value: 89, below: 50 } }],
    });
    expect(fetchHistory).not.toHaveBeenCalled();
    commands.mockClear();
    fetchHistory.mockResolvedValueOnce(Response.json([[recorded("21")]]));
    const response = await get(app);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const payload = await response.json();
    expect(payload).toEqual({ ok: true, comparison: { kind: "compared", value: 21, observedAt: "2026-03-05T13:04:00.000Z", passed: true, changed: true } });
    expectSafe(payload);
    expect(commands.mock.calls).toEqual([
      ["trace/list", { domain: "automation", item_id: ITEM }],
      ["trace/get", { domain: "automation", item_id: ITEM, run_id: ID }],
    ]);
    expect(fetchHistory).toHaveBeenCalledTimes(1);
    const [url, init] = fetchHistory.mock.calls[0];
    const requested = new URL(String(url));
    expect(decodeURIComponent(requested.pathname)).toBe("/api/history/period/2026-03-05T12:34:06.123456Z");
    expect([...requested.searchParams]).toEqual([
      ["filter_entity_id", KITCHEN_LUX],
      ["end_time", "2026-03-05T13:04:06.123456Z"],
      ["skip_initial_state", "1"],
      ["significant_changes_only", "0"],
    ]);
    expect(init).toMatchObject({ method: "GET", redirect: "error", body: undefined });
    expect(fake.writes()).toEqual({ ws: [], rest: [] });
  });

  it("rejects foreign runs, arbitrary history queries, unrelated conditions, and ineligible sensors", async () => {
    const { app, fetchHistory, commands } = setup({ list: [run()], get: detail() });
    expect((await app.request(COMPARE + "?" + query)).status).toBe(400);
    expect((await app.request(COMPARE, { method: "POST", headers })).status).toBe(404);
    expect((await get(app, COMPARE, new URLSearchParams(query + "&from=2026-01-01"))).status).toBe(400);
    expect((await get(app, COMPARE, new URLSearchParams(query + "&sensor=" + KITCHEN_LUX))).status).toBe(400);
    expect((await get(app, COMPARE, new URLSearchParams({ sensor: "person.owner", step: leaf, at }))).status).toBe(400);
    expect(commands).not.toHaveBeenCalled();
    expect((await get(app, COMPARE.replace(ID, UNRETAINED))).status).toBe(404);
    expect(commands.mock.calls).toEqual([["trace/list", { domain: "automation", item_id: ITEM }]]);
    for (const invalid of [
      new URLSearchParams({ sensor: KITCHEN_LUX, step: "condition/1", at }),
      new URLSearchParams({ sensor: KITCHEN_LUX, step: leaf, at: "2026-03-05T13:04:00.000Z" }),
      new URLSearchParams({ sensor: "sensor.unrelated", step: leaf, at }),
      new URLSearchParams({ sensor: SENSOR, step: leaf, at }),
    ]) {
      expect((await get(app, COMPARE, invalid)).status).toBe(404);
    }
    expect(fetchHistory).not.toHaveBeenCalled();
  });

  it("uses the pre-run reading even when the traced condition ran later", async () => {
    const laterStep = step(leaf, { result: false, state: 89 }, { timestamp: LATER });
    const { app, fetchHistory } = setup({ list: [run()], get: detail({}, laterStep) });
    const later = "2026-03-05T13:04:05.143456Z";
    fetchHistory.mockResolvedValueOnce(Response.json([[recorded("21"), { ...recorded("101"), last_updated: later, last_changed: later }]]));
    const response = await get(app, COMPARE, new URLSearchParams({ sensor: KITCHEN_LUX, step: leaf, at: "2026-03-05T13:04:06.123Z" }));
    const payload = await response.json();
    expect(payload).toEqual({
      ok: true,
      comparison: {
        kind: "compared",
        value: 21,
        observedAt: "2026-03-05T13:04:00.000Z",
        passed: true,
        changed: true,
        nearStart: {
          kind: "observed",
          observedAt: later,
          elapsedMicros: 20_000,
          value: 101,
          valueChanged: true,
          thresholdChanged: true,
        },
      },
    });
    expectSafe(payload);
    expect(fetchHistory).toHaveBeenCalledTimes(1);
    expect(new URL(String(fetchHistory.mock.calls[0][0])).searchParams.get("end_time")).toBe("2026-03-05T13:04:06.123456Z");
  });

  it("rejects trace readings with templates, attributes, multiple sensors, inconsistent results, or a duplicate step", async () => {
    for (const ambiguous of [
      detail({ value_template: "{{ ignored }}" }),
      detail({ attribute: "test_attribute" }),
      detail({ entity_id: [SENSOR, KITCHEN_LUX] }),
      detail({ below: 150 }),
      detail({}, [...step(leaf, { result: false, state: 89 }), ...step(leaf, { result: false, state: 91 })]),
    ]) {
      const { app, fetchHistory } = setup({ list: [run()], get: ambiguous });
      expect((await get(app)).status).toBe(404);
      expect(fetchHistory).not.toHaveBeenCalled();
    }
  });

  it("distinguishes upstream truncation and refusal and accepts only one comparison in flight", async () => {
    const { app, fetchHistory } = setup({ list: [run()], get: detail() });
    fetchHistory.mockResolvedValueOnce(new Response("", { status: 206 }));
    expect(await (await get(app)).json()).toEqual({ ok: true, comparison: { kind: "history-limited" } });
    fetchHistory.mockResolvedValueOnce(Response.json({ secret: TOKEN }, { status: 403 }));
    expect(await (await get(app)).json()).toEqual({ ok: true, comparison: { kind: "history-unavailable" } });

    let finish!: (response: Response) => void;
    fetchHistory.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const first = get(app);
    await vi.waitFor(() => expect(fetchHistory).toHaveBeenCalledTimes(3));
    expect((await get(app)).status).toBe(429);
    finish(Response.json([[recorded("101")]]));
    expect(await (await first).json()).toMatchObject({ comparison: { kind: "compared", passed: false, changed: false } });
  });
});
