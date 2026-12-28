import { describe, expect, it } from "vitest";

import type { LiveState } from "../../../shared/live.ts";
import { createStore, createStream, HIDDEN_MS, SILENCE_MS, type StreamSource, type Timers } from "./store.ts";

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
const LAMP = "light.lamp";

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
    const store = createStore();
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
    const store = createStore();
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
    const store = createStore();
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
