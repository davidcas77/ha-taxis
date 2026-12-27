import {
  addedState,
  changedState,
  type EntitiesEvent,
  type LiveDelta,
  type LiveSnapshot,
  type LiveStale,
  type LiveState,
  type LiveStates,
} from "../../shared/live.ts";
import type { HaSocket } from "../ha/socket.ts";

// The one subscribe_entities subscription, the states it has reported, and who
// is listening. It starts with the first listener and ends a while after the
// last one leaves.

export const LINGER_MS = 30_000;
export const JOIN_MS = 100;
export const CHECK_MS = 30_000;
export const MAX_BACKOFF_MS = 30_000;

export type LiveEvent = ({ type: "snapshot" } & LiveSnapshot) | ({ type: "delta" } & LiveDelta) | ({ type: "stale" } & LiveStale);
export type LiveListener = (event: LiveEvent) => void;

export type LiveDeps = {
  subscribe: HaSocket["subscribe"];
  // A small read. A half-open connection sends no events and no close, so this is
  // what notices: its timeout drops the connection, which ends the subscription.
  check: () => Promise<unknown>;
  // The entities to follow: those of the current hierarchy that aren't disabled.
  entityIds: () => Promise<string[]>;
  // The same ids from the last read made, with that read to tell a new one by. Reads nothing.
  latest?: () => { read: object; ids: string[] } | null;
  errorText: (e: unknown) => string;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
};

export function liveStates(deps: LiveDeps) {
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const listeners = new Set<LiveListener>();
  const states = new Map<string, LiveState>();
  const changed = new Set<string>();
  // Bumped whenever the current subscription is given up; what still arrives for
  // an older one is ignored.
  let generation = 0;
  let running = false;
  let ready = false;
  let ids: string[] = [];
  let seen: object | null = null;
  let stale: string | null = null;
  let backoff = 1000;
  let unsubscribe: (() => void) | null = null;
  let linger: unknown = null;
  let retry: unknown = null;
  let flush: unknown = null;
  let alive: unknown = null;

  const emit = (event: LiveEvent) => {
    for (const l of listeners) l(event);
  };
  const snapshot = (): LiveEvent => ({ type: "snapshot", states: Object.fromEntries(states) });

  function release() {
    generation += 1;
    unsubscribe?.();
    unsubscribe = null;
    ready = false;
    states.clear();
    changed.clear();
    for (const t of [retry, flush, alive]) if (t !== null) clearTimer(t);
    retry = flush = alive = null;
  }

  function sendChanges() {
    flush = null;
    const set: LiveStates = {};
    const gone: string[] = [];
    for (const id of changed) {
      const state = states.get(id);
      if (state) set[id] = state;
      else gone.push(id);
    }
    changed.clear();
    emit({ type: "delta", set, gone });
  }

  function receive(event: EntitiesEvent, wanted: ReadonlySet<string>) {
    for (const [id, added] of Object.entries(event.a ?? {}))
      if (wanted.has(id)) {
        states.set(id, addedState(id, added));
        changed.add(id);
      }
    for (const [id, change] of Object.entries(event.c ?? {})) {
      const previous = states.get(id);
      if (!previous) continue;
      const next = changedState(id, previous, change);
      // An attribute Taxis doesn't pass on changed: nothing to tell.
      if (JSON.stringify(next) === JSON.stringify(previous)) continue;
      states.set(id, next);
      changed.add(id);
    }
    for (const id of event.r ?? []) if (states.delete(id)) changed.add(id);
    // The first event holds every state.
    if (!ready) {
      ready = true;
      stale = null;
      backoff = 1000;
      changed.clear();
      emit(snapshot());
    } else if (changed.size && flush === null) flush = setTimer(sendChanges, JOIN_MS);
  }

  function failed(error: string) {
    release();
    stale = error;
    emit({ type: "stale", error });
    if (!listeners.size) {
      // Nobody waits for it: the next listener starts afresh.
      running = false;
      return;
    }
    retry = setTimer(() => {
      retry = null;
      void start();
    }, backoff);
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
  }

  function keepChecking() {
    alive = setTimer(() => {
      // A failure shows as the subscription closing.
      deps.check().catch(() => {});
      keepChecking();
      follow();
    }, CHECK_MS);
  }

  async function start(known?: string[]) {
    release();
    running = true;
    const mine = generation;
    try {
      ids = known ?? (await deps.entityIds());
      if (mine !== generation) return;
      // Home Assistant reads an empty list as "every entity".
      if (!ids.length) return receive({}, new Set());
      const wanted = new Set(ids);
      const end = await deps.subscribe(
        "subscribe_entities",
        { entity_ids: ids },
        (event) => {
          if (mine === generation) receive(event as EntitiesEvent, wanted);
        },
        () => {
          if (mine === generation) failed("The connection to Home Assistant closed.");
        },
      );
      if (mine !== generation) end();
      else {
        unsubscribe = end;
        keepChecking();
      }
    } catch (e) {
      if (mine === generation) failed(deps.errorText(e));
    }
  }

  // Home Assistant may have gained or lost entities since the subscription began.
  async function recheck() {
    const mine = generation;
    const now = await deps.entityIds().catch(() => null);
    if (!now || mine !== generation || !ready) return;
    if (differ(now)) await start(now);
  }

  const differ = (now: string[]) => {
    const before = new Set(ids);
    return now.length !== ids.length || !now.every((id) => before.has(id));
  };

  // While pages stay open: someone's Refresh may have found new entities.
  function follow() {
    const latest = deps.latest?.();
    if (!latest || latest.read === seen || !ready) return;
    seen = latest.read;
    if (differ(latest.ids)) void start(latest.ids);
  }

  function stop() {
    release();
    running = false;
    linger = null;
    stale = null;
    backoff = 1000;
  }

  return {
    /** Adds a listener, which hears the states at once if they are there. Returns what removes it. */
    join(listener: LiveListener): () => void {
      if (linger !== null) clearTimer(linger);
      linger = null;
      listeners.add(listener);
      if (!running) void start();
      else if (ready) {
        listener(snapshot());
        void recheck();
      } else if (stale !== null) listener({ type: "stale", error: stale });
      return () => {
        if (!listeners.delete(listener) || listeners.size) return;
        linger = setTimer(stop, LINGER_MS);
      };
    },
  };
}
