import { useCallback, useEffect, useRef, useState } from "react";
import type { Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import { useTaxisData } from "./state.tsx";

export function useRoomRead<T>(key: string | null, load: () => Promise<T>) {
  const pending = useRef<{ key: string; request: Promise<T> } | null>(null);
  const [response, setResponse] = useState<{ key: string; value: T } | null>(null);
  useEffect(() => {
    if (key === null) return;
    if (pending.current?.key !== key) pending.current = { key, request: load() };
    let active = true;
    void pending.current.request.then((value) => {
      if (active) setResponse({ key, value });
    });
    return () => {
      active = false;
    };
  }, [key, load]);
  return response?.key === key ? response.value : null;
}

// The server keeps a home read for a short time, so a recipes answer can come from a newer read than the page.
// Load the page's view once to catch up. `answer` is the stamp of a successful recipes read, `page` the view's.
export function useCatchUp(answer: string | null, page: string) {
  const { loading, reload } = useTaxisData();
  const [step, setStep] = useState<"ready" | "reloading" | "spent">("ready");
  const mismatch = answer !== null && answer !== page;
  useEffect(() => {
    if (answer === page) setStep("ready");
    else if (mismatch && step === "ready" && !loading) {
      setStep("reloading");
      void reload(false).finally(() => setStep("spent"));
    }
  }, [answer, page, mismatch, step, loading, reload]);
  const restart = useCallback(() => setStep("ready"), []);
  return { catchingUp: mismatch && (step !== "spent" || loading), restart };
}

export function useRoomReads(h: Hierarchy, read: boolean, decisionScope = "") {
  const [guideAttempt, setGuideAttempt] = useState(0);
  const [recipeAttempt, setRecipeAttempt] = useState(0);
  const decisions = useRoomRead(read ? JSON.stringify([guideAttempt, decisionScope]) : null, api.guide);
  const loadRecipes = useCallback(() => api.recipesState(false, false, h.fetchedAt), [h.fetchedAt]);
  const result = useRoomRead(read ? JSON.stringify([recipeAttempt, h.fetchedAt]) : null, loadRecipes);
  const installed = result?.ok && result.fetchedAt === h.fetchedAt ? result.installed : null;
  const { catchingUp, restart } = useCatchUp(result?.ok && typeof result.fetchedAt === "string" ? result.fetchedAt : null, h.fetchedAt);

  return {
    guide: decisions?.ok ? decisions.guide : null,
    guideFailed: decisions?.ok === false,
    readingGuide: !decisions,
    installed,
    readingRecipes: !result || catchingUp,
    recipesFailed: result?.ok === false,
    recipesUnverified: result?.ok === true && !installed && !catchingUp,
    retryGuide: () => setGuideAttempt((value) => value + 1),
    retryRecipes: () => {
      restart();
      setRecipeAttempt((value) => value + 1);
    },
  };
}

export function useRoomLightControllers(areaId: string | null, fetchedAt: string) {
  const load = useCallback(() => api.roomLightControllers(areaId ?? ""), [areaId]);
  return useRoomRead(areaId ? JSON.stringify([areaId, fetchedAt]) : null, load);
}
