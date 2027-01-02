// The user's own automations: what they control and what starts them. Reading
// every config is slow, so it is read once per hierarchy, shared by Overview and
// the rooms, and never holds up the page.
import { useEffect, useState } from "react";
import type { OwnControls } from "../../shared/room-possibilities.ts";
import { api } from "./api.ts";

let shared: { fetchedAt: string; request: Promise<OwnControls> } | null = null;

export function useOwnControls(fetchedAt: string): [OwnControls, () => void] {
  const [answer, setAnswer] = useState<{ fetchedAt: string; controls: OwnControls } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    if (shared?.fetchedAt !== fetchedAt) {
      // Names the page's read so the server keeps it. A newer one may still answer: ids that are gone are ignored.
      const request = api.recipesState(false, true, fetchedAt).then(
        (result): OwnControls =>
          result.ok && result.controls
            ? {
                controls: result.controls,
                starts: result.starts ?? {},
                pressed: result.pressed ?? {},
                unread: result.unread ?? [],
                summaries: result.summaries,
              }
            : "failed",
        (): OwnControls => "failed",
      );
      shared = { fetchedAt, request };
      // A failed read is tried again by the next page that asks.
      void request.then((controls) => {
        if (controls === "failed" && shared?.request === request) shared = null;
      });
    }
    void shared.request.then((controls) => {
      if (active) setAnswer({ fetchedAt, controls });
    });
    return () => {
      active = false;
    };
  }, [fetchedAt, attempt]);
  const retry = () => {
    setAnswer(null);
    setAttempt((value) => value + 1);
  };
  return [answer?.fetchedAt === fetchedAt ? answer.controls : "loading", retry];
}
