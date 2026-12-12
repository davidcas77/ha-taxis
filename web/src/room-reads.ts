import { useCallback, useEffect, useRef, useState } from "react";
import type { Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";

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

export function useRoomReads(h: Hierarchy, read: boolean, decisionScope = "") {
  const [guideAttempt, setGuideAttempt] = useState(0);
  const [recipeAttempt, setRecipeAttempt] = useState(0);
  const decisions = useRoomRead(read ? JSON.stringify([guideAttempt, decisionScope]) : null, api.guide);
  const result = useRoomRead(read ? JSON.stringify([recipeAttempt, h.fetchedAt]) : null, api.recipesState);
  const installed = result?.ok && result.fetchedAt === h.fetchedAt ? result.installed : null;

  return {
    guide: decisions?.ok ? decisions.guide : null,
    guideFailed: decisions?.ok === false,
    readingGuide: !decisions,
    installed,
    readingRecipes: !result,
    recipesFailed: result?.ok === false,
    recipesUnverified: result?.ok === true && !installed,
    retryGuide: () => setGuideAttempt((value) => value + 1),
    retryRecipes: () => setRecipeAttempt((value) => value + 1),
  };
}

export function useRoomLightControllers(areaId: string | null, fetchedAt: string) {
  const load = useCallback(() => api.roomLightControllers(areaId ?? ""), [areaId]);
  return useRoomRead(areaId ? JSON.stringify([areaId, fetchedAt]) : null, load);
}
