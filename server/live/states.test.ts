import { describe, expect, it } from "vitest";

import { CHECK_MS, liveStates, type LiveEvent } from "./states.ts";

// Time and Home Assistant by hand: timers run only when advanced.
function setup(ids: string[] = ["light.a", "sensor.b"], latest?: () => { read: object; ids: string[] } | null) {
  let now = 0;
  let timers: { at: number; fn: () => void }[] = [];
  const subs: { ids: unknown; event: (e: unknown) => void; close: () => void; ended: boolean }[] = [];
  const control = { ids, fail: false, checks: 0 };
  const store = liveStates({
    latest,
    subscribe: async (_type, payload, event, close) => {
      if (control.fail) throw new Error("no");
      const sub = { ids: payload.entity_ids, event, close, ended: false };
      subs.push(sub);
      return () => void (sub.ended = true);
    },
    entityIds: async () => control.ids,
    check: async () => {
      control.checks += 1;
      throw new Error("timed out");
    },
    errorText: (e) => (e as Error).message,
    setTimer: (fn, ms) => {
      const t = { at: now + ms, fn };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => void (timers = timers.filter((x) => x !== t)),
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const advance = async (ms: number) => {
    now += ms;
    for (const t of timers.filter((x) => x.at <= now)) {
      timers = timers.filter((x) => x !== t);
      t.fn();
    }
    await settle();
  };
  const listen = async () => {
    const heard: LiveEvent[] = [];
    const leave = store.join((e) => heard.push(e));
    await settle();
    return { heard, leave };
  };
  return { subs, control, advance, listen };
}

const ALL = { a: { "light.a": { s: "on", a: { brightness: 1, access_token: "s" }, lc: 1 }, "sensor.b": { s: "1", lc: 1 }, "sensor.other": { s: "9", lc: 1 } } };

describe("live states store", () => {
  it("shares one subscription and sends the wanted states, trimmed", async () => {
    const t = setup();
    const one = await t.listen();
    t.subs[0].event(ALL);
    const two = await t.listen();
    expect(t.subs).toHaveLength(1);
    expect(t.subs[0].ids).toEqual(["light.a", "sensor.b"]);
    const snapshot = {
      type: "snapshot",
      states: { "light.a": { s: "on", a: { brightness: 1 }, c: 1000 }, "sensor.b": { s: "1", a: {}, c: 1000 } },
    };
    expect(one.heard).toEqual([snapshot]);
    expect(two.heard).toEqual([snapshot]);
  });

  it("joins changes for 100 ms and ignores what isn't passed on", async () => {
    const t = setup();
    const one = await t.listen();
    t.subs[0].event(ALL);
    t.subs[0].event({ c: { "light.a": { "+": { lu: 2, a: { effect: "x" } } } } });
    await t.advance(100);
    expect(one.heard).toHaveLength(1);
    t.subs[0].event({ c: { "light.a": { "+": { s: "off", lc: 2 } } } });
    t.subs[0].event({ r: ["sensor.b"] });
    await t.advance(99);
    expect(one.heard).toHaveLength(1);
    await t.advance(1);
    expect(one.heard[1]).toEqual({ type: "delta", set: { "light.a": { s: "off", a: { brightness: 1 }, c: 2000 } }, gone: ["sensor.b"] });
  });

  it("says stale at once on a drop, retries 1s doubling to 30s, then sends everything again", async () => {
    const t = setup();
    const one = await t.listen();
    t.subs[0].event(ALL);
    t.control.fail = true;
    t.subs[0].close();
    expect(one.heard.at(-1)).toMatchObject({ type: "stale" });
    for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
      const before = one.heard.length;
      await t.advance(delay - 1);
      expect(one.heard).toHaveLength(before);
      await t.advance(1);
      expect(one.heard).toHaveLength(before + 1);
    }
    expect((await t.listen()).heard).toEqual([{ type: "stale", error: "no" }]);
    t.control.fail = false;
    await t.advance(30000);
    t.subs[1].event(ALL);
    expect(one.heard.at(-1)).toMatchObject({ type: "snapshot" });
  });

  it("ends the subscription 30 s after the last listener leaves, and not before", async () => {
    const t = setup();
    const one = await t.listen();
    t.subs[0].event(ALL);
    one.leave();
    await t.advance(29_999);
    const two = await t.listen();
    await t.advance(1);
    expect(t.subs[0].ended).toBe(false);
    two.leave();
    await t.advance(30_000);
    expect(t.subs[0].ended).toBe(true);
    await t.listen();
    expect(t.subs).toHaveLength(2);
  });

  it("reads something every 30 s while subscribed, and stops with the subscription", async () => {
    const t = setup();
    const one = await t.listen();
    t.subs[0].event(ALL);
    await t.advance(29_999);
    expect(t.control.checks).toBe(0);
    await t.advance(1);
    await t.advance(30_000);
    expect(t.control.checks).toBe(2);
    one.leave();
    await t.advance(30_000);
    const after = t.control.checks;
    await t.advance(90_000);
    expect(t.control.checks).toBe(after);
  });

  it("subscribes again when the entities have changed, and never with an empty list", async () => {
    const t = setup();
    await t.listen();
    t.subs[0].event(ALL);
    t.control.ids = ["light.a"];
    await t.listen();
    expect(t.subs[0].ended).toBe(true);
    expect(t.subs[1].ids).toEqual(["light.a"]);

    const none = setup([]);
    expect((await none.listen()).heard).toEqual([{ type: "snapshot", states: {} }]);
    expect(none.subs).toEqual([]);
  });
});

describe("entities found while a page stays open", () => {
  it("subscribes again when a new read has them, and reads nothing itself", async () => {
    let last = { read: {}, ids: ["light.a", "sensor.b"] };
    const t = setup(undefined, () => last);
    await t.listen();
    t.subs[0].event(ALL);
    await t.advance(CHECK_MS);
    expect(t.subs).toHaveLength(1);
    last = { read: {}, ids: ["light.a", "sensor.b", "light.new"] };
    await t.advance(CHECK_MS);
    expect(t.subs.at(-1)!.ids).toEqual(["light.a", "sensor.b", "light.new"]);
    expect(t.subs[0].ended).toBe(true);
  });
});
