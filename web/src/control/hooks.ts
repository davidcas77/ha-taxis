import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import type { ControlIntent } from "../../../shared/control.ts";
import type { InventorySettings } from "../../../shared/inventory.ts";
import type { LiveState } from "../../../shared/live.ts";
import type { Hierarchy } from "../../../shared/types.ts";
import { api, control } from "../api.ts";
import { createFavourites } from "./favourites-store.ts";
import { expectationFor, question, type Lookup } from "./model.ts";
import { cell, createPress, createStore, createStream, type Expectation, type StreamSource } from "./store.ts";

// The panel's one store and stream, and the hooks that read them.

export const store = createStore();
const stream = createStream(store, () => new EventSource("api/live") as unknown as StreamSource);

/** Follows the home while the panel is open. */
export function useLiveStream() {
  useEffect(() => {
    const seen = () => stream.visibility(document.hidden);
    stream.start();
    document.addEventListener("visibilitychange", seen);
    return () => {
      document.removeEventListener("visibilitychange", seen);
      stream.stop();
    };
  }, []);
}

/** The states of these entities. Redraws only when one of them changes. */
export function useStates(ids: readonly string[]): Lookup {
  const key = ids.join(",");
  const [subscribe, read] = useMemo(() => {
    const list = key ? key.split(",") : [];
    let cache: (LiveState | undefined)[] | null = null;
    let lookup: Lookup = () => undefined;
    return [
      (listener: () => void) => store.subscribe(list, listener),
      () => {
        const next = list.map(store.get);
        if (!cache || next.some((state, i) => state !== cache![i])) {
          cache = next;
          const map = new Map(list.map((id, i) => [id, next[i]]));
          lookup = (id) => map.get(id);
        }
        return lookup;
      },
    ] as const;
  }, [key]);
  return useSyncExternalStore(subscribe, read);
}

export const useStatus = () => useSyncExternalStore(store.subscribeStatus, store.status);

export function useNow(every = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

export const message = cell<{ text: string; n: number } | null>(null);
export const say = (text: string) => message.set({ text, n: (message.get()?.n ?? 0) + 1 });

export const asking = cell<{ question: string; answer: (yes: boolean) => void } | null>(null);
function ask(text: string) {
  // Only one question at a time: a new one answers the old one with no.
  asking.get()?.answer(false);
  return new Promise<boolean>((resolve) => {
    asking.set({
      question: text,
      answer: (yes) => {
        asking.set(null);
        resolve(yes);
      },
    });
  });
}

export const favourites = createFavourites({ read: api.panelSettings, write: api.savePanelSettings }, say);

const press = createPress({ store, send: control, ask, say });

export type Act = (intent: ControlIntent, entityIds: string[], value?: number | string, room?: string) => Promise<boolean>;

export function createAct(h: Hierarchy): Act {
  return (intent, entityIds, value, room) => {
    if (!entityIds.length) return Promise.resolve(false);
    const entity = (id: string) => h.entities[id];
    const nameOf = (id: string) => entity(id)?.name ?? id;
    const expectation: Expectation = {};
    for (const id of entityIds) {
      const expect = expectationFor(intent, value, entity(id)?.domain ?? "", store.get(id));
      if (expect) expectation[id] = expect;
    }
    const guarded = entityIds.map((id) => ({ entityId: id, domain: entity(id)?.domain ?? "", deviceClass: entity(id)?.deviceClass ?? null }));
    return press({ intent, entityIds, ...(value === undefined ? {} : { value }) }, expectation, {
      nameOf,
      ...question(intent, value, guarded, nameOf, room),
    });
  };
}

export type PanelContextValue = { h: Hierarchy; inventory: InventorySettings; act: Act };
export const PanelContext = createContext<PanelContextValue | null>(null);
export function usePanel() {
  const value = useContext(PanelContext);
  if (!value) throw new Error("The control panel context is missing.");
  return value;
}
