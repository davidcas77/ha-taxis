import { describe, expect, it } from "vitest";

import type { ControlRequest, ControlResponse } from "../../../shared/control.ts";
import type { LiveState } from "../../../shared/live.ts";
import {
  agrees,
  CONFIRM_MS,
  createPress,
  createStore,
  createStream,
  HIDDEN_MS,
  SILENCE_MS,
  latestOnly,
  sendLater,
  SETTLE_MS,
  type StreamSource,
  type Timers,
} from "./store.ts";

function fakeTimers() {
  let now = 0;
  let next = 0;
  const waiting = new Map<number, { at: number; fn: () => void }>();
  const timers: Timers = {
    set: (fn, ms) => {
      waiting.set(++next, { at: now + ms, fn });
      return next;
    },
    clear: (t) => void waiting.delete(t as number),
  };
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = [...waiting].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      waiting.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = until;
  };
  return { timers, advance };
}

const state = (s: string, a: Record<string, unknown> = {}): LiveState => ({ s, a, c: 0 });
const set = (id: string, s: string) => ({ set: { [id]: state(s) }, gone: [] });
const LAMP = "light.lamp";

function setUp(answers: ControlResponse[] = [{ ok: true }], yes = true) {
  const clock = fakeTimers();
  const store = createStore(clock.timers);
  store.snapshot({ [LAMP]: state("off"), "light.other": state("off") });
  const sent: ControlRequest[] = [];
  const said: string[] = [];
  const asked: string[] = [];
  const press = createPress({
    store,
    send: async (request) => {
      sent.push(request);
      return answers.shift() ?? { ok: true };
    },
    ask: async (q) => {
      asked.push(q);
      return yes;
    },
    say: (m) => void said.push(m),
  });
  const about = { nameOf: () => "Kitchen ceiling", confirm: false, question: "Unlock the door?" };
  return { ...clock, store, press, sent, said, asked, about };
}

describe("a press", () => {
  it("shows the expected state at once and keeps it until the live state agrees", async () => {
    const { store, press, about, advance, said } = setUp();
    let redraws = 0;
    let others = 0;
    store.subscribe([LAMP], () => redraws++);
    store.subscribe(["light.other"], () => others++);
    const done = press({ intent: "on", entityIds: [LAMP] }, { [LAMP]: { s: "on" } }, about);
    expect(store.get(LAMP)?.s).toBe("on");
    await done;
    store.delta(set(LAMP, "on"));
    store.delta(set(LAMP, "off"));
    expect(store.get(LAMP)?.s).toBe("off");
    advance(CONFIRM_MS);
    expect(said).toEqual([]);
    expect(redraws).toBeGreaterThan(0);
    expect(others).toBe(0);
  });

  it("goes back at once with the server's sentence when the request fails", async () => {
    const { store, press, about, said } = setUp([{ ok: false, error: "Home Assistant said no." }]);
    expect(await press({ intent: "on", entityIds: [LAMP] }, { [LAMP]: { s: "on" } }, about)).toBe(false);
    expect(store.get(LAMP)?.s).toBe("off");
    expect(said).toEqual(["Home Assistant said no."]);
  });

  it("goes back after five seconds when the state never comes", async () => {
    const { store, press, about, advance, said } = setUp();
    await press({ intent: "on", entityIds: [LAMP] }, { [LAMP]: { s: "on" } }, about);
    advance(CONFIRM_MS - 1);
    expect(store.get(LAMP)?.s).toBe("on");
    advance(1);
    expect(store.get(LAMP)?.s).toBe("off");
    expect(said).toEqual(["Kitchen ceiling didn't respond."]);
  });

  it("is replaced by a newer one, whose state an older answer or update doesn't touch", async () => {
    const { store, about, advance, said } = setUp();
    let release!: (r: ControlResponse) => void;
    const first = createPress({
      store,
      send: () => new Promise((resolve) => (release = resolve)),
      ask: async () => true,
      say: (m) => void said.push(m),
    })({ intent: "on", entityIds: [LAMP] }, { [LAMP]: { s: "on" } }, about);
    const second = store.expect({ [LAMP]: { s: "off" } });
    store.answered(second, () => said.push("missing"));
    // The older press arrives late: the newer one still shows.
    store.delta(set(LAMP, "on"));
    expect(store.get(LAMP)?.s).toBe("off");
    release({ ok: false, error: "too late" });
    await first;
    expect(store.get(LAMP)?.s).toBe("off");
    store.delta(set(LAMP, "off"));
    advance(CONFIRM_MS);
    expect(said).toEqual(["too late"]);
  });

  it("believes a state that didn't move only after a moment", async () => {
    const { store, press, about, advance, said } = setUp();
    await press({ intent: "off", entityIds: [LAMP] }, { [LAMP]: { s: "off" } }, about);
    advance(SETTLE_MS);
    store.delta(set(LAMP, "on"));
    expect(store.get(LAMP)?.s).toBe("on");
    advance(CONFIRM_MS);
    expect(said).toEqual([]);
  });

  it("asks first when it must, and again when only the server says so", async () => {
    const first = setUp([{ ok: true }]);
    await first.press({ intent: "unlock", entityIds: ["lock.front"] }, {}, { ...first.about, confirm: true });
    expect(first.asked).toHaveLength(1);
    expect(first.sent).toEqual([{ intent: "unlock", entityIds: ["lock.front"], confirmed: true }]);

    const second = setUp([{ ok: false, error: "Confirm", needsConfirm: true }, { ok: true }]);
    await second.press({ intent: "open", entityIds: ["cover.group"] }, {}, second.about);
    expect(second.sent.map((r) => r.confirmed)).toEqual([undefined, true]);
    expect(second.said).toEqual([]);

    const no = setUp([], false);
    await no.press({ intent: "unlock", entityIds: ["lock.front"] }, {}, { ...no.about, confirm: true });
    expect(no.sent).toEqual([]);
  });
});

describe("agrees", () => {
  it("allows for rounding and for something on its way", () => {
    expect(agrees(state("on", { brightness: 101 }), { s: "on", a: { brightness: 102 }, near: { brightness: 4 } })).toBe(true);
    expect(agrees(state("on", { brightness: 120 }), { s: "on", a: { brightness: 102 }, near: { brightness: 4 } })).toBe(false);
    expect(agrees(state("opening", {}), { s: "open", moving: ["opening"], a: { current_position: 50 } })).toBe(true);
    expect(agrees(state("unlocking"), { s: "unlocked", also: ["unlocking"] })).toBe(true);
  });
});

describe("slider and stepper sending", () => {
  it("sends one at a time and always the last value", async () => {
    const sent: number[] = [];
    const releases: (() => void)[] = [];
    const push = latestOnly<number>((v) => {
      sent.push(v);
      return new Promise<void>((resolve) => releases.push(resolve));
    });
    const running = push(1);
    void push(2);
    void push(3);
    expect(sent).toEqual([1]);
    releases[0]();
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([1, 3]);
    releases[1]();
    await running;
  });

  it("adds presses up and sends once, or at once when flushed", () => {
    const { timers, advance } = fakeTimers();
    const sent: number[] = [];
    const later = sendLater<number>((v) => sent.push(v), 600, timers);
    later.push(20);
    advance(500);
    later.push(21);
    advance(599);
    expect(sent).toEqual([]);
    advance(1);
    later.push(22);
    later.flush();
    expect(sent).toEqual([21, 22]);
  });
});

describe("a change right after a press", () => {
  it("shows once the expected state was reported, answered or not, and is no failure", () => {
    const { timers, advance } = fakeTimers();
    const store = createStore(timers);
    store.snapshot({ [LAMP]: state("off") });
    const token = store.expect({ [LAMP]: { s: "on" } });
    store.delta(set(LAMP, "on"));
    store.delta(set(LAMP, "off"));
    expect(store.get(LAMP)?.s).toBe("off");
    const missing: string[][] = [];
    store.answered(token, (ids) => missing.push(ids));
    advance(CONFIRM_MS);
    expect(missing).toEqual([]);
  });
});

describe("the live stream", () => {
  function fakeSources() {
    const opened: (StreamSource & { emit: (type: string, data?: unknown) => void; closed: boolean })[] = [];
    const open = () => {
      const listeners = new Map<string, (event: { data?: string }) => void>();
      const source = {
        closed: false,
        addEventListener: (type: string, l: (event: { data?: string }) => void) => void listeners.set(type, l),
        close: () => void (source.closed = true),
        emit: (type: string, data?: unknown) => listeners.get(type)?.({ data: JSON.stringify(data) }),
      };
      opened.push(source);
      return source;
    };
    return { opened, open };
  }

  it("reconnects with backoff and keeps what it showed, saying since when", () => {
    const { timers, advance } = fakeTimers();
    const store = createStore(timers);
    const { opened, open } = fakeSources();
    let time = 100;
    createStream(store, open, timers, () => time).start();
    opened[0].emit("snapshot", { states: { [LAMP]: state("on") } });
    expect(store.status()).toMatchObject({ state: "live" });
    opened[0].emit("error");
    expect(store.status()).toEqual({ state: "stale", since: 100, loaded: true });
    expect(store.get(LAMP)?.s).toBe("on");
    expect(opened[0].closed).toBe(true);
    advance(1000);
    expect(opened).toHaveLength(2);
    time = 200;
    opened[1].emit("error");
    advance(1999);
    expect(opened).toHaveLength(2);
    advance(1);
    expect(opened).toHaveLength(3);
    expect(store.status().since).toBe(100);
    opened[2].emit("snapshot", { states: {} });
    expect(store.status()).toMatchObject({ state: "live", since: null });
    expect(store.get(LAMP)).toBeUndefined();
  });

  it("takes 50 seconds without any event for a dead stream", () => {
    const { timers, advance } = fakeTimers();
    const store = createStore(timers);
    const { opened, open } = fakeSources();
    createStream(store, open, timers, () => 7).start();
    opened[0].emit("snapshot", { states: {} });
    advance(SILENCE_MS - 1);
    opened[0].emit("ping", 1);
    advance(SILENCE_MS - 1);
    expect(store.status().state).toBe("live");
    advance(1);
    expect(store.status().state).toBe("stale");
    expect(opened[0].closed).toBe(true);
    advance(1000);
    expect(opened).toHaveLength(2);
  });

  it("closes after a minute hidden and opens at once when seen again", () => {
    const { timers, advance } = fakeTimers();
    const store = createStore(timers);
    const { opened, open } = fakeSources();
    const stream = createStream(store, open, timers, () => 5);
    stream.start();
    opened[0].emit("snapshot", { states: {} });
    stream.visibility(true);
    // Pings keep a hidden page's stream alive.
    advance(40_000);
    opened[0].emit("ping", 1);
    advance(HIDDEN_MS - 40_000 - 1);
    expect(opened[0].closed).toBe(false);
    advance(1);
    expect(opened[0].closed).toBe(true);
    expect(store.status().state).toBe("stale");
    stream.visibility(false);
    expect(opened).toHaveLength(2);
  });
});
