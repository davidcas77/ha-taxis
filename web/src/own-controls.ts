// The user's own automations and what they control. Reading every config is
// slow, so it is read once per hierarchy, shared by Overview and the rooms, and
// never holds up the page.
import { useEffect, useState } from "react";
import type { OwnControls } from "../../shared/room-possibilities.ts";
import { api } from "./api.ts";

let shared: { fetchedAt: string; request: Promise<OwnControls> } | null = null;

export function useOwnControls(fetchedAt: string): OwnControls {
  const [answer, setAnswer] = useState<{ fetchedAt: string; controls: OwnControls } | null>(null);
  useEffect(() => {
    let active = true;
    if (shared?.fetchedAt !== fetchedAt) {
      const request = api.recipesState(false, true).then((result) => (result.ok && result.fetchedAt === fetchedAt ? (result.controls ?? null) : null));
      shared = { fetchedAt, request };
      // A failed read is tried again by the next page that asks.
      void request.then((controls) => {
        if (!controls && shared?.request === request) shared = null;
      });
    }
    void shared.request.then((controls) => {
      if (active) setAnswer({ fetchedAt, controls });
    });
    return () => {
      active = false;
    };
  }, [fetchedAt]);
  return answer?.fetchedAt === fetchedAt ? answer.controls : null;
}
