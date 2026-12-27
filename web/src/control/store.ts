import type { ControlRequest, ControlResponse } from "../../../shared/control.ts";
import { applyDelta, type LiveDelta, type LiveState, type LiveStates } from "../../../shared/live.ts";

// The panel's data, with no React in it: the live states, the expected states a
// press lays over them until Home Assistant agrees, the stream from /api/live,
// and sliders that send one request at a time.

export const CONFIRM_MS = 5000;
export const SETTLE_MS = 1000;
export const HIDDEN_MS = 60_000;
export const MAX_RETRY_MS = 30_000;
// Two pings and a bit: longer without any event and the stream is dead.
export const SILENCE_MS = 50_000;

export type Timers = { set: (fn: () => void, ms: number) => unknown; clear: (t: unknown) => void };
export const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) };

// What a press should lead to, for one entity, in the live state's own units.
export type Expect = {
  s?: string;
  // Other states that also mean it worked.
  also?: readonly string[];
  // States that mean it is on the way, whatever the attributes say yet.
  moving?: readonly string[];
  a?: Record<string, number | string>;
  // How far a number may be off (devices round to their own steps).
  near?: Record<string, number>;
};
export type Expectation = Record<string, Expect>;

export function agrees(live: LiveState, expect: Expect): boolean {
  if (expect.moving?.includes(live.s)) return true;
  if (expect.s !== undefined && live.s !== expect.s && !expect.also?.includes(live.s)) return false;
  return Object.entries(expect.a ?? {}).every(([key, value]) => {
    const now = live.a[key];
    return typeof value === "number" ? typeof now === "number" && Math.abs(now - value) <= (expect.near?.[key] ?? 0) : now === value;
  });
}

export type Status = { state: "connecting" | "live" | "stale"; since: number | null; loaded: boolean };

type Entry = { token: number; expect: Expect };

export type Store = ReturnType<typeof createStore>;

export function createStore(timers: Timers = realTimers) {
  let live: LiveStates = {};
  // The live states with the expectations laid over them. An entity's object
  // changes only when the entity does, so a card can tell whether to redraw.
  const shown = new Map<string, LiveState>();
  const entries = new Map<string, Entry>();
  const listeners = new Map<string, Set<() => void>>();
  const statusListeners = new Set<() => void>();
  let status: Status = { state: "connecting", since: null, loaded: false };
  let token = 0;

  function refresh(ids: Iterable<string>) {
    const call = new Set<() => void>();
    for (const id of ids) {
      const state = Object.hasOwn(live, id) ? live[id] : undefined;
      const over = entries.get(id)?.expect;
      if (!state) shown.delete(id);
      else shown.set(id, over ? { s: over.s ?? state.s, a: { ...state.a, ...over.a }, c: state.c } : state);
      for (const l of listeners.get(id) ?? []) call.add(l);
    }
    for (const l of call) l();
  }

  const setStatus = (next: Status) => {
    if (next.state === status.state && next.since === status.since && next.loaded === status.loaded) return;
    status = next;
    for (const l of statusListeners) l();
  };

  // Live states changed: drop what Home Assistant now agrees with, answered or
  // not, so that whatever comes next shows.
  function arrived(ids: string[]) {
    for (const id of ids) {
      const entry = entries.get(id);
      if (entry && Object.hasOwn(live, id) && agrees(live[id], entry.expect)) entries.delete(id);
    }
    refresh(ids);
  }

  const mine = (of: number) => [...entries].filter(([, e]) => e.token === of).map(([id]) => id);
  function remove(ids: string[]) {
    for (const id of ids) entries.delete(id);
    refresh(ids);
  }

  return {
    get: (id: string): LiveState | undefined => shown.get(id),
    status: () => status,
    subscribe(ids: readonly string[], listener: () => void): () => void {
      for (const id of ids) {
        let set = listeners.get(id);
        if (!set) listeners.set(id, (set = new Set()));
        set.add(listener);
      }
      return () => {
        for (const id of ids) {
          const set = listeners.get(id);
          set?.delete(listener);
          if (set && !set.size) listeners.delete(id);
        }
      };
    },
    subscribeStatus(listener: () => void): () => void {
      statusListeners.add(listener);
      return () => void statusListeners.delete(listener);
    },

    snapshot(states: LiveStates) {
      const before = live;
      live = states;
      setStatus({ state: "live", since: null, loaded: true });
      const ids = [...new Set([...Object.keys(before), ...Object.keys(states)])];
      arrived(ids.filter((id) => JSON.stringify(before[id]) !== JSON.stringify(states[id])));
    },
    delta(delta: LiveDelta) {
      live = applyDelta(live, delta);
      setStatus({ state: "live", since: null, loaded: status.loaded });
      arrived([...Object.keys(delta.set), ...delta.gone]);
    },
    /** The states shown may be old, since `now` unless they already were. */
    stale(now: number) {
      // Nothing read yet: nothing on screen can be old.
      if (!status.loaded) return;
      setStatus({ state: "stale", since: status.since ?? now, loaded: true });
    },

    /** Shows the expected states at once. A newer press replaces an older one. */
    expect(expectation: Expectation): number {
      token += 1;
      for (const [id, expect] of Object.entries(expectation)) entries.set(id, { token, expect });
      refresh(Object.keys(expectation));
      return token;
    },
    /** The request failed: back to what Home Assistant says. */
    drop(of: number) {
      remove(mine(of));
    },
    /**
     * The request was accepted. What doesn't agree within CONFIRM_MS goes back,
     * and `missing` hears which.
     */
    answered(of: number, missing: (ids: string[]) => void) {
      const ids = mine(of);
      if (!ids.length) return;
      // Agreement without any news may be the state from before an older press
      // that is still on its way: wait a moment before believing it.
      timers.set(() => remove(mine(of).filter((id) => Object.hasOwn(live, id) && agrees(live[id], entries.get(id)!.expect))), SETTLE_MS);
      timers.set(() => {
        const left = mine(of);
        const failed = left.filter((id) => !Object.hasOwn(live, id) || !agrees(live[id], entries.get(id)!.expect));
        remove(left);
        if (failed.length) missing(failed);
      }, CONFIRM_MS);
    },
  };
}

export type PressAbout = {
  // For messages: what an entity is called.
  nameOf: (entityId: string) => string;
  // Ask before sending; `question` is also asked when only the server says so.
  confirm: boolean;
  question: string;
};
export type PressDeps = {
  store: Store;
  send: (request: ControlRequest) => Promise<ControlResponse>;
  ask: (question: string) => Promise<boolean>;
  say: (message: string) => void;
};

/** Sends one control, showing the expected state until Home Assistant answers. */
export function createPress({ store, send, ask, say }: PressDeps) {
  return async function press(request: ControlRequest, expectation: Expectation, about: PressAbout): Promise<boolean> {
    let confirmed = about.confirm;
    if (confirmed && !(await ask(about.question))) return false;
    for (;;) {
      const token = store.expect(expectation);
      const answer = await send(confirmed ? { ...request, confirmed: true } : request);
      if (answer.ok) {
        store.answered(token, (ids) => {
          const what = ids.length === 1 ? about.nameOf(ids[0]) : `${about.nameOf(ids[0])} and ${ids.length - 1} more`;
          // With the stream down there is no telling whether it worked.
          say(store.status().state === "live" ? `${what} didn't respond.` : `Couldn't check whether ${what} responded.`);
        });
        return true;
      }
      store.drop(token);
      if (answer.needsConfirm && !confirmed) {
        confirmed = await ask(about.question);
        if (confirmed) continue;
        return false;
      }
      say(answer.error);
      return false;
    }
  };
}

/** One request at a time, and always the last value given. Resolves when all is sent. */
export function latestOnly<T>(send: (value: T) => Promise<unknown>) {
  let running: Promise<void> | null = null;
  let next: { value: T } | null = null;
  async function drain() {
    try {
      while (next) {
        const { value } = next;
        next = null;
        await send(value);
      }
    } finally {
      running = null;
    }
  }
  return function push(value: T): Promise<void> {
    next = { value };
    return (running ??= drain());
  };
}

/** Presses that add up, sent once when they stop. `flush` sends what waits. */
export function sendLater<T>(send: (value: T) => void, ms: number, timers: Timers = realTimers) {
  let waiting: { value: T; timer: unknown } | null = null;
  const flush = () => {
    if (!waiting) return;
    timers.clear(waiting.timer);
    const { value } = waiting;
    waiting = null;
    send(value);
  };
  return {
    push(value: T) {
      if (waiting) timers.clear(waiting.timer);
      waiting = { value, timer: timers.set(flush, ms) };
    },
    flush,
  };
}

// The parts of EventSource used here, so tests can pass a fake.
export type StreamSource = {
  addEventListener: (type: string, listener: (event: { data?: string }) => void) => void;
  close: () => void;
};

/** Follows /api/live for the store: reconnects, and rests while the page is hidden. */
export function createStream(store: Store, open: () => StreamSource, timers: Timers = realTimers, now: () => number = Date.now) {
  let source: StreamSource | null = null;
  let retry: unknown = null;
  let rest: unknown = null;
  let backoff = 1000;
  let running = false;

  let silence: unknown = null;

  const close = () => {
    if (silence !== null) timers.clear(silence);
    silence = null;
    source?.close();
    source = null;
    if (retry !== null) timers.clear(retry);
    retry = null;
  };

  function connect() {
    close();
    const current = open();
    source = current;
    const failed = () => {
      if (source !== current) return;
      // EventSource gives up for good on a server error: reconnect ourselves.
      close();
      store.stale(now());
      retry = timers.set(connect, backoff);
      backoff = Math.min(backoff * 2, MAX_RETRY_MS);
    };
    // A half-open stream says nothing, not even that it failed.
    const heard = () => {
      if (silence !== null) timers.clear(silence);
      silence = timers.set(failed, SILENCE_MS);
    };
    heard();
    const on = (type: string, handle: (data: never) => void) =>
      current.addEventListener(type, (event) => {
        if (source !== current) return;
        heard();
        handle(JSON.parse(event.data ?? "null") as never);
      });
    on("snapshot", (data: { states: LiveStates }) => {
      backoff = 1000;
      store.snapshot(data.states);
    });
    on("delta", (data: LiveDelta) => store.delta(data));
    on("stale", () => store.stale(now()));
    on("ping", () => {});
    current.addEventListener("error", failed);
  }

  const stopResting = () => {
    if (rest !== null) timers.clear(rest);
    rest = null;
  };

  return {
    start() {
      running = true;
      connect();
    },
    stop() {
      running = false;
      stopResting();
      close();
      store.stale(now());
    },
    visibility(hidden: boolean) {
      if (!running) return;
      stopResting();
      if (hidden) {
        rest = timers.set(() => {
          close();
          store.stale(now());
        }, HIDDEN_MS);
      } else if (!source) {
        backoff = 1000;
        connect();
      }
    },
  };
}

/** A value that one place in the page draws. */
export function cell<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      for (const l of listeners) l();
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}
