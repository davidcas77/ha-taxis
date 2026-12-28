import { applyDelta, type LiveDelta, type LiveState, type LiveStates } from "../../../shared/live.ts";

// The live states, with no React in it: the store and the stream from /api/live.

export const HIDDEN_MS = 60_000;
export const MAX_RETRY_MS = 30_000;
// Two pings and a bit: longer without any event and the stream is dead.
export const SILENCE_MS = 50_000;

export type Timers = { set: (fn: () => void, ms: number) => unknown; clear: (t: unknown) => void };
export const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) };

export type Status = { state: "connecting" | "live" | "stale"; since: number | null; loaded: boolean };

export type Store = ReturnType<typeof createStore>;

export function createStore() {
  let live: LiveStates = {};
  // An entity's object changes only when the entity does, so a page can tell
  // whether to redraw.
  const shown = new Map<string, LiveState>();
  const listeners = new Map<string, Set<() => void>>();
  const statusListeners = new Set<() => void>();
  let status: Status = { state: "connecting", since: null, loaded: false };

  function refresh(ids: Iterable<string>) {
    const call = new Set<() => void>();
    for (const id of ids) {
      const state = Object.hasOwn(live, id) ? live[id] : undefined;
      if (!state) shown.delete(id);
      else shown.set(id, state);
      for (const l of listeners.get(id) ?? []) call.add(l);
    }
    for (const l of call) l();
  }

  const setStatus = (next: Status) => {
    if (next.state === status.state && next.since === status.since && next.loaded === status.loaded) return;
    status = next;
    for (const l of statusListeners) l();
  };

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
      refresh(ids.filter((id) => JSON.stringify(before[id]) !== JSON.stringify(states[id])));
    },
    delta(delta: LiveDelta) {
      live = applyDelta(live, delta);
      setStatus({ state: "live", since: null, loaded: status.loaded });
      refresh([...Object.keys(delta.set), ...delta.gone]);
    },
    /** The states shown may be old, since `now` unless they already were. */
    stale(now: number) {
      // Nothing read yet: nothing on screen can be old.
      if (!status.loaded) return;
      setStatus({ state: "stale", since: status.since ?? now, loaded: true });
    },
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
