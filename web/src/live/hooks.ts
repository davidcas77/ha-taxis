import { useEffect, useMemo, useSyncExternalStore } from "react";

import type { LiveState } from "../../../shared/live.ts";
import { createStore, createStream, type StreamSource } from "./store.ts";

// The one store and stream of live states, and the hooks that read them.

export const store = createStore();
const stream = createStream(store, () => new EventSource("api/live") as unknown as StreamSource);

/** Follows the home while the page is open. */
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

type Lookup = (entityId: string) => LiveState | undefined;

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
