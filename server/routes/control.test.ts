import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CONTROL_INTENTS, controlCalls, type ControlResponse } from "../../shared/control.ts";
import { testStore } from "../ai/test-store.ts";
import { createApp } from "../app.ts";
import { applyHistory } from "../changes/history.ts";
import { changeStore } from "../changes/store.ts";
import type { AppContext } from "../context.ts";
import { HaReader } from "../ha/reader.ts";
import { assertControlAction, CONTROL_SERVICES, SlowService, Unreachable, type ControlAction } from "../ha/socket.ts";
import { settingsStore } from "../settings.ts";
import { controlRoutes } from "./control.ts";

const TOKEN = "secret-token-123";
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((f) => f()));

type State = { entity_id: string; state: string; attributes: Record<string, unknown>; disabled?: boolean; unique_id?: string };
const state = (entity_id: string, attributes: Record<string, unknown> = {}, extra: Partial<State> = {}): State => ({
  entity_id,
  state: "off",
  attributes,
  ...extra,
});

function setup(options: { writes?: boolean; act?: (action: ControlAction) => Promise<void> } = {}) {
  const { store, close } = testStore();
  cleanups.push(close);
  const states: State[] = [
    state("automation.a"),
    state("automation.old", {}, { disabled: true }),
    state("light.a"),
    state("lock.front"),
    state("switch.a"),
    state("cover.garage", { device_class: "garage", supported_features: 15 }),
  ];
  const sent: ControlAction[] = [];
  const reads: string[] = [];
  const raw = () => ({
    states,
    entities: states.map((s) => ({ entity_id: s.entity_id, platform: "demo", disabled_by: s.disabled ? "user" : null, unique_id: s.unique_id })),
  });
  const command = async <T>(type: string): Promise<T> => {
    reads.push(type);
    if (type === "get_config") return {} as T;
    if (type === "get_states") return structuredClone(raw().states) as T;
    if (type === "config/entity_registry/list") return raw().entities as unknown as T;
    return [] as unknown as T;
  };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const app = createApp({
    mode: "dev",
    version: "test",
    target: { ok: true, target: { wsUrl: "ws://ha.test/api/websocket", restUrl: "http://ha.test/api", token: TOKEN, mode: "dev" } },
    ha: {
      command,
      write: async () => {
        throw new Error("A control writes nothing.");
      },
      act: async (action) => {
        assertControlAction(action);
        sent.push(action);
        await options.act?.(action);
      },
    },
    rest: null,
    homeAssistantWrites: options.writes,
    db: store.db,
    settings: settingsStore(store.db),
    changes: changeStore(store.db),
    history: applyHistory(store.db),
    clock: Date.now,
    logger,
    webRoot: null,
  });
  const post = async (body: unknown, headers: Record<string, string> = { "X-Taxis-Request": "1" }) => {
    const res = await app.request("/api/control", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: (text.startsWith("{") ? JSON.parse(text) : text) as ControlResponse };
  };
  return { post, sent, states, reads, logger };
}

const on = { intent: "on", entityIds: ["automation.a"] };
const off = { intent: "off", entityIds: ["automation.a"] };

describe("POST /api/control", () => {
  it("turns an intent into the service, and logs the press", async () => {
    const t = setup();
    expect(await t.post(off)).toEqual({ status: 200, body: { ok: true } });
    expect(t.sent).toEqual([{ domain: "automation", service: "turn_off", entityIds: ["automation.a"], data: { stop_actions: true } }]);
    expect(t.logger.info).toHaveBeenCalledWith("Control: off, 1 automations");
  });

  it.each([
    "not json",
    [],
    {},
    { ...on, service: "toggle" },
    { ...on, intent: "toggle" },
    { ...on, intent: "brightness" },
    { ...on, intent: "unlock" },
    { ...on, entityIds: [] },
    { ...on, entityIds: "automation.a" },
    { ...on, entityIds: ["automation.a", "automation.a"] },
    { ...on, entityIds: ["all"] },
    { ...on, entityIds: ["automation.A"] },
    { ...on, entityIds: Array.from({ length: 501 }, (_, i) => `automation.n${i}`) },
    { ...on, value: 1 },
    { ...on, value: null },
    { ...on, confirmed: true },
  ])("refuses the body %j", async (body) => {
    const t = setup();
    expect((await t.post(body)).status).toBe(400);
    expect(t.sent).toEqual([]);
  });

  it("needs the Taxis header", async () => {
    const t = setup();
    expect((await t.post(on, {})).status).toBe(400);
    expect(t.sent).toEqual([]);
  });

  it("is refused in read-only mode", async () => {
    const t = setup({ writes: false });
    expect((await t.post(on)).status).toBe(403);
    expect(t.sent).toEqual([]);
  });

  it("refuses a disabled automation, and an unknown one after one fresh look", async () => {
    const t = setup();
    expect((await t.post({ intent: "off", entityIds: ["automation.old"] })).status).toBe(400);
    await t.post(off);
    t.reads.length = 0;
    expect(await t.post({ intent: "off", entityIds: ["automation.nope"] })).toMatchObject({ status: 400, body: { ok: false } });
    expect(t.reads.filter((r) => r === "get_states")).toHaveLength(1);
    expect(t.sent).toHaveLength(1);
  });

  it.each(["light.a", "lock.front", "switch.a", "cover.garage"])("refuses %s, which isn't an automation", async (entityId) => {
    const t = setup();
    for (const intent of ["on", "off"]) {
      expect((await t.post({ intent, entityIds: [entityId] })).status).toBe(400);
      expect((await t.post({ intent, entityIds: ["automation.a", entityId] })).status).toBe(400);
    }
    expect(t.sent).toEqual([]);
  });

  it("finds an automation added since the cached read, and does not drop the cache for a press", async () => {
    const t = setup();
    await t.post(off);
    t.states.push(state("automation.new"));
    t.reads.length = 0;
    expect((await t.post({ intent: "off", entityIds: ["automation.new"] })).status).toBe(200);
    expect(t.reads.filter((r) => r === "get_states")).toHaveLength(1);
    t.reads.length = 0;
    await t.post(off);
    expect(t.reads).toEqual([]);
  });

  // More than one call: they go in hundreds.
  const many = Array.from({ length: 101 }, (_, i) => `automation.n${i}`);
  const inMany = async (act: (action: ControlAction) => Promise<void>) => {
    const t = setup({ act });
    t.states.push(...many.map((id) => state(id)));
    return { t, res: await t.post({ intent: "on", entityIds: many }) };
  };
  const second = (action: ControlAction) => action.entityIds.length === 1;

  it("says how many did not respond, without the token", async () => {
    const { t, res } = await inMany(async (action) => {
      if (second(action)) throw new Error(`Timeout near ${TOKEN}`);
    });
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ ok: false, error: expect.stringContaining("1 of 101 automations didn't respond. Home Assistant said: Timeout near") });
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
    expect(JSON.stringify(t.logger.error.mock.calls)).not.toContain(TOKEN);
    expect(t.sent).toHaveLength(2);
  });

  it("names the one that did not respond, without a count", async () => {
    const t = setup({
      act: async () => {
        throw new Error("No such service");
      },
    });
    const res = await t.post(on);
    expect(res.body).toEqual({ ok: false, error: "automation.a didn't respond. Home Assistant said: No such service" });
  });

  const gone = () => new Unreachable("The connection to Home Assistant closed.");
  const sentAndGone = () => Object.assign(gone(), { sent: true });
  const dropped = "The connection to Home Assistant dropped. It may still have happened: check before you try again.";

  it.each([
    ["isn't answering when nothing was sent", gone, "Home Assistant isn't answering. Try again in a moment."],
    ["may have done it when the call had gone out", sentAndGone, dropped],
  ])("says Home Assistant %s", async (_, error, sentence) => {
    const fail = async () => {
      throw error();
    };
    const expected = { status: 502, body: { ok: false, error: sentence } };
    expect(await setup({ act: fail }).post(on)).toEqual(expected);
    expect((await inMany(fail)).res).toEqual(expected);
  });

  it("keeps counting when only some calls lost the connection", async () => {
    const { res } = await inMany(async (action) => {
      if (second(action)) throw sentAndGone();
    });
    expect(res.body).toEqual({ ok: false, error: `1 of 101 automations: t${dropped.slice(1)}` });
  });

  it("words a slow service as maybe still happening, not as Home Assistant's answer", async () => {
    const { res } = await inMany(async (action) => {
      if (second(action)) throw new SlowService("automation.turn_on");
    });
    expect(res).toEqual({ status: 502, body: { ok: false, error: "1 of 101 automations are taking long. It may still happen." } });
  });

  it("takes 20 presses at once and no more", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const t = setup({ act: () => gate });
    const held = Array.from({ length: 20 }, () => t.post(on));
    await vi.waitFor(() => expect(t.sent).toHaveLength(20));
    expect((await t.post(on)).status).toBe(429);
    release();
    expect((await Promise.all(held)).map((r) => r.status)).toEqual(Array(20).fill(200));
    expect((await t.post(on)).status).toBe(200);
  });
});

describe("an automation made from a description", () => {
  const DRAFT = "taxis_draft_0123456789abcdef";
  // Whatever its entity id says.
  const draft = (over: Partial<State> = {}) => state("automation.my_evening", { id: DRAFT }, over);
  const refused = { status: 400, body: { ok: false, error: "One of these was made from a description. Switch it on under Automations, Describe." } };

  it.each([
    ["alone", draft(), ["automation.my_evening"]],
    ["among other things", draft(), ["automation.a", "automation.mine", "automation.my_evening"]],
    ["unavailable, with no id in its state", state("automation.my_evening", {}, { state: "unavailable", unique_id: DRAFT }), ["automation.my_evening"]],
  ])("is not switched on: %s", async (_, automation, entityIds) => {
    const t = setup();
    t.states.push(state("automation.mine", { id: "17" }), automation);
    expect(await t.post({ intent: "on", entityIds })).toEqual(refused);
    expect(t.sent).toEqual([]);
  });

  it("counts one installed after the last read", async () => {
    const t = setup();
    t.states.push(state("automation.mine", { id: "17" }));
    expect((await t.post({ intent: "on", entityIds: ["automation.mine"] })).status).toBe(200);
    t.states.push(draft());
    expect(await t.post({ intent: "on", entityIds: ["automation.mine", "automation.my_evening"] })).toEqual(refused);
    expect(t.sent).toHaveLength(1);
  });

  it("is switched off whatever its config says, and the user's own go on", async () => {
    const t = setup();
    t.states.push(state("automation.mine", { id: "17" }), draft({ state: "on" }));
    // The route reads no config: edited or unreadable makes no difference.
    expect((await t.post({ intent: "off", entityIds: ["automation.my_evening"] })).status).toBe(200);
    expect((await t.post({ intent: "on", entityIds: ["automation.mine"] })).status).toBe(200);
    expect(t.sent).toEqual([
      { domain: "automation", service: "turn_off", entityIds: ["automation.my_evening"], data: { stop_actions: true } },
      { domain: "automation", service: "turn_on", entityIds: ["automation.mine"] },
    ]);
  });

  it("is switched off while an Apply runs", async () => {
    const reader = new HaReader({
      ha: {
        command: async <T>(type: string): Promise<T> => (type === "get_states" ? [draft({ state: "on" })] : type === "get_config" ? {} : []) as T,
      },
      rest: null,
      notConfigured: "not configured",
      clock: Date.now,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    const act = vi.fn(async (_action: ControlAction) => {});
    const ctx = { reader, ha: { act }, target: { ok: true }, logger: { info() {}, error() {} }, errorText: String } as unknown as AppContext;
    const app = new Hono().route("/", controlRoutes(ctx));
    reader.tryBeginApply();
    const res = await app.request("/control", { method: "POST", body: JSON.stringify({ intent: "off", entityIds: ["automation.my_evening"] }) });
    expect(res.status).toBe(200);
    expect(act).toHaveBeenCalledTimes(1);
  });
});

describe("a press and the reads", () => {
  function pressing() {
    let now = 1_000_000;
    let fullReads = 0;
    let down = false;
    const reader = new HaReader({
      ha: {
        command: async <T>(type: string): Promise<T> => {
          if (down) throw new Error("Home Assistant is away.");
          if (type === "get_states") {
            fullReads += 1;
            return [{ entity_id: "automation.a", state: "off", attributes: {} }] as T;
          }
          return (type === "get_config" ? {} : []) as T;
        },
      },
      rest: null,
      notConfigured: "not configured",
      clock: () => now,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    const act = vi.fn(async (_action: ControlAction) => {});
    const ctx = { reader, ha: { act }, target: { ok: true }, logger: { info() {}, error() {} }, errorText: String } as unknown as AppContext;
    const app = new Hono().route("/", controlRoutes(ctx));
    const post = async (body: unknown) => (await app.request("/control", { method: "POST", body: JSON.stringify(body) })).status;
    return { post, act, reader, fail: () => (down = true), reads: () => fullReads, wait: (ms: number) => (now += ms) };
  }

  it("switches off from an old read, or a dropped one, without reading", async () => {
    const t = pressing();
    expect(await t.post(off)).toBe(200);
    expect(t.reads()).toBe(1);
    t.wait(3_600_000);
    expect(await t.post(off)).toBe(200);
    t.reader.invalidate();
    expect(await t.post(off)).toBe(200);
    expect(t.reads()).toBe(1);
    expect(t.act).toHaveBeenCalledTimes(3);
  });

  it("switches on from a read made now", async () => {
    const t = pressing();
    expect(await t.post(on)).toBe(200);
    expect(await t.post(on)).toBe(200);
    expect(t.reads()).toBe(2);
  });

  it("refuses to switch on when the fresh read fails, whatever the old one says", async () => {
    const t = pressing();
    await t.post(off);
    t.fail();
    expect(await t.post(on)).toBe(502);
    expect(t.act).toHaveBeenCalledTimes(1);
  });

  it("spends exactly one fresh read on a refusal, also the first time", async () => {
    const t = pressing();
    const unknown = { intent: "off", entityIds: ["automation.nope"] };
    expect(await t.post(unknown)).toBe(400);
    expect(t.reads()).toBe(1);
    expect(await t.post(unknown)).toBe(400);
    expect(t.reads()).toBe(2);
    expect(t.act).not.toHaveBeenCalled();
  });
});

describe("the table and the intents", () => {
  it("produces only listed calls, and reaches every listed one", () => {
    const entities = { "automation.a": { domain: "automation", disabled: false } };
    const reached = CONTROL_INTENTS.flatMap((intent) => {
      const plan = controlCalls({ intent, entityIds: ["automation.a"] }, entities);
      if (!plan.ok) throw new Error(plan.error);
      return plan.calls.map((call) => {
        expect(() => assertControlAction(call)).not.toThrow();
        return `${call.domain}.${call.service}`;
      });
    });
    expect(reached.sort()).toEqual(Object.keys(CONTROL_SERVICES).sort());
  });
});

describe("who may act on the house", () => {
  const ALLOWED = ["ha/socket.ts", "ha/write-access.ts", "context.ts", "routes/control.ts", "routes/handover.ts", "changes/switch-automation.ts"];
  const ACTS = /\.act\b|\bact\??:|\bact\(|["'`]act["'`]|\{\s*act\s*[,}]/;

  it("is only the control route and Go live", () => {
    const root = join(import.meta.dirname, "..");
    const found = (readdirSync(root, { recursive: true }) as string[])
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .filter((file) => ACTS.test(readFileSync(join(root, file), "utf8")));
    expect(found).toContain("routes/control.ts");
    expect(found.filter((file) => !ALLOWED.includes(file))).toEqual([]);
  });
});
