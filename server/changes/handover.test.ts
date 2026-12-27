import { describe, expect, it } from "vitest";

import type { HandoverRecord } from "../../shared/handover.ts";
import { SlowService } from "../ha/socket.ts";
import type { RawRegistry } from "../model/hierarchy.ts";
import { goLive, handBack, type HandoverIO } from "./handover.ts";

function fake(states: Record<string, "on" | "off">) {
  const t = {
    states: { ...states } as Record<string, "on" | "off">,
    log: [] as string[],
    broken: new Set<string>(), // "<id>:on" or "<id>:off" that Home Assistant refuses
    slow: new Set<string>(), // the same, unanswered: the test applies the change later
    records: [] as HandoverRecord[],
    io: {} as HandoverIO,
  };
  t.io = {
    sleep: async () => {},
    records: {
      all: () => structuredClone(t.records),
      save: (records) => {
        t.records = structuredClone(records);
        t.log.push(`record ${records.map((r) => `${r.automationId}:${r.state}`).join() || "none"}`);
      },
    },
    readFresh: async () =>
      ({
        states: Object.entries(t.states).map(([id, state]) => ({ entity_id: `automation.${id}`, state, attributes: { id } })),
      }) as unknown as RawRegistry,
    ha: {
      act: async ({ service, entityIds }) => {
        const id = entityIds[0].slice("automation.".length);
        const to = service === "turn_on" ? "on" : "off";
        if (t.broken.has(`${id}:${to}`)) throw new Error("refused");
        if (t.slow.has(`${id}:${to}`)) throw new SlowService(`automation.${service}`);
        t.states[id] = to;
        t.log.push(`${id} ${to}`);
      },
    },
  };
  return t;
}

const entry = (id: string) => ({ id, name: id });
const plan = { taxis: entry("taxis_x"), switchOff: [entry("one"), entry("two")], held: [], at: "2026-01-01" };
const record = (automationId: string, stoodDown: string[], state: "live" | "switching" = "live"): HandoverRecord => ({
  automationId,
  name: automationId,
  state,
  at: "2026-01-01",
  stoodDown: stoodDown.map(entry),
});

describe("goLive", () => {
  it("saves the record first, switches the others off, then Taxis on", async () => {
    const t = fake({ one: "on", two: "on", taxis_x: "off" });
    expect((await goLive(t.io, plan)).ok).toBe(true);
    expect(t.log).toEqual(["record taxis_x:switching", "one off", "two off", "taxis_x on", "record taxis_x:live"]);
  });

  it("switches back what it switched when one fails", async () => {
    const t = fake({ one: "on", two: "on", taxis_x: "off" });
    t.broken.add("two:off");
    const result = await goLive(t.io, plan);
    expect(result.ok).toBe(false);
    expect(t.states).toEqual({ one: "on", two: "on", taxis_x: "off" });
    expect(t.records).toEqual([]);
    expect(result.steps.map((s) => `${s.id} ${s.to} ${s.ok}`)).toEqual(["one off true", "two off false", "one on true"]);
  });

  it("says so and keeps the record when switching back fails too", async () => {
    const t = fake({ one: "on", two: "on", taxis_x: "off" });
    t.broken.add("taxis_x:on");
    t.broken.add("one:on");
    const result = await goLive(t.io, plan);
    expect(result).toMatchObject({ ok: false });
    expect(result.error).toContain("not everything could be switched back");
    expect(t.records).toMatchObject([{ state: "switching", stoodDown: [{ id: "one" }] }]);
  });
});

describe("goLive rollback when Taxis can't be switched off again", () => {
  // Taxis switches on, but that can't be read back: ten unreadable reads (the whole wait), or every one from then on.
  it.each([
    ["on", 10, ["one off", "two off", "taxis_x on"]],
    ["unknown", Infinity, ["one off", "two off", "taxis_x on"]],
  ])("leaves the others off and keeps the record (Taxis %s)", async (_, unreadable, calls) => {
    const t = fake({ one: "on", two: "on", taxis_x: "off" });
    t.broken.add("taxis_x:off");
    const act = t.io.ha.act;
    const readFresh = t.io.readFresh;
    let blind = 0;
    t.io.ha.act = async (action) => {
      await act(action);
      if (action.entityIds[0] === "automation.taxis_x") blind = unreadable;
    };
    t.io.readFresh = async (scope) => {
      if (blind-- > 0) throw new Error("socket closed");
      return readFresh(scope);
    };
    const result = await goLive(t.io, plan);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("left off") });
    expect(t.states).toEqual({ one: "off", two: "off", taxis_x: "on" });
    expect(t.log.filter((l) => !l.startsWith("record"))).toEqual(calls);
    expect(t.records).toMatchObject([{ state: "switching", stoodDown: [{ id: "one" }, { id: "two" }] }]);
  });
});

describe("handBack", () => {
  it("switches Taxis off first, and leaves off what another hand-over holds", async () => {
    const t = fake({ one: "off", two: "off", taxis_x: "on" });
    t.records = [record("taxis_x", ["one", "two"]), record("taxis_y", ["two"])];
    const result = await handBack(t.io, { id: "taxis_x", name: "x" }, t.records[0]);
    expect(result.ok).toBe(true);
    expect(t.states).toEqual({ one: "on", two: "off", taxis_x: "off" });
    expect(result.steps[2]).toMatchObject({ id: "two", to: "off", message: expect.stringContaining("taxis_y") });
    expect(t.records.map((r) => r.automationId)).toEqual(["taxis_y"]);
    expect(t.log.indexOf("taxis_x off")).toBeLessThan(t.log.indexOf("one on"));
  });

  it("leaves the others off when Taxis can't be switched off", async () => {
    const t = fake({ one: "off", taxis_x: "on" });
    t.broken.add("taxis_x:off");
    t.records = [record("taxis_x", ["one"])];
    expect((await handBack(t.io, { id: "taxis_x", name: "x" }, t.records[0])).ok).toBe(false);
    expect(t.states.one).toBe("off");
    expect(t.records).toMatchObject([{ state: "switching", stoodDown: [{ id: "one" }] }]);
  });

  it("keeps a record of what is still switched off", async () => {
    const t = fake({ one: "off", two: "off", taxis_x: "on" });
    t.broken.add("two:on");
    t.records = [record("taxis_x", ["one", "two"])];
    expect((await handBack(t.io, { id: "taxis_x", name: "x" }, t.records[0])).ok).toBe(false);
    expect(t.records).toMatchObject([{ state: "switching", stoodDown: [{ id: "two" }] }]);
  });

  it("only switches Taxis off when there is no record", async () => {
    const t = fake({ one: "on", taxis_x: "on" });
    expect((await handBack(t.io, { id: "taxis_x", name: "x" }, null)).ok).toBe(true);
    expect(t.log).toEqual(["taxis_x off"]);
  });
});

describe("a call that got no answer", () => {
  const all = [{ id: "one" }, { id: "two" }];
  const back = async (t: ReturnType<typeof fake>) => {
    t.slow.clear();
    expect((await handBack(t.io, entry("taxis_x"), t.records[0])).ok).toBe(true);
    expect(t.states).toEqual({ one: "on", two: "on", taxis_x: "off" });
    expect(t.records).toEqual([]);
  };

  it("keeps the whole record when switching one off is late", async () => {
    const t = fake({ one: "on", two: "on", taxis_x: "off" });
    t.slow.add("two:off");
    expect((await goLive(t.io, plan)).error).toContain("may still change");
    expect(t.records).toMatchObject([{ state: "switching", stoodDown: all }]);
    t.states.two = "off";
    await back(t);
  });

  it("leaves the others off when switching Taxis on is late", async () => {
    const t = fake({ one: "on", two: "on", taxis_x: "off" });
    t.slow.add("taxis_x:on");
    expect((await goLive(t.io, plan)).error).toContain("may still change");
    expect(t.states).toMatchObject({ one: "off", two: "off" });
    expect(t.records).toMatchObject([{ state: "switching", stoodDown: all }]);
    t.states.taxis_x = "on";
    await back(t);
  });

  it("keeps the whole record when switching one back is late", async () => {
    const t = fake({ one: "on", two: "on", taxis_x: "off" });
    t.broken.add("two:off");
    t.slow.add("one:on");
    expect((await goLive(t.io, plan)).error).toContain("may still change");
    expect(t.records).toMatchObject([{ state: "switching", stoodDown: all }]);
    await back(t);
  });
});

describe("handing back one that is no longer there", () => {
  it("says so, finishes and drops the record", async () => {
    const t = fake({ one: "off", taxis_x: "on" });
    t.records = [record("taxis_x", ["renamed", "one"])];
    const result = await handBack(t.io, entry("taxis_x"), t.records[0]);
    expect(result).toMatchObject({ ok: false, done: true, error: expect.stringContaining("switch it on yourself") });
    expect(result.steps[1]).toMatchObject({ id: "renamed", ok: false });
    expect(t.states).toEqual({ one: "on", taxis_x: "off" });
    expect(t.records).toEqual([]);
  });
});
