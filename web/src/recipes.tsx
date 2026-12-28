import { useEffect, useMemo, useState } from "react";
import { planHouseRecipes } from "../../shared/recipes-house.ts";
import { resolveSpaces } from "../../shared/spaces.ts";
import { planRecipes, type RecipeInstalled } from "../../shared/recipes.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import { RecipeRecords } from "./recipe-records.tsx";
import { cellAutomationId } from "./recipe-status.ts";
import { useTaxis, type Route } from "./state.tsx";

// Explanations are available even when the installed-state read fails. Never
// plan or offer changes from fabricated installed data.
export function useRecipeCells(h: Hierarchy) {
  const { inventory, naming, parameters, changes, inventoryLoaded, namingLoaded, parametersLoaded } = useTaxis();
  const [installed, setInstalled] = useState<RecipeInstalled | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stale = false;
    setInstalled(null);
    setError(null);
    void api.recipesState().then((r) => {
      if (stale) return;
      setError(r.ok ? null : r.error);
      setInstalled(r.ok ? r.installed : null);
    });
    return () => {
      stale = true;
    };
  }, [h.fetchedAt]);
  const ready = inventoryLoaded && namingLoaded && parametersLoaded;
  const cells = useMemo(
    () =>
      installed && ready
        ? [
            ...planRecipes(h, inventory, naming, parameters, installed, changes),
            ...planHouseRecipes(h, inventory, naming, parameters, installed, changes),
            ...resolveSpaces(h, changes).flatMap((space) =>
              planHouseRecipes(h, inventory, naming, parameters, installed, changes, false, { kind: "space", space }),
            ),
          ].map((cell) => ({ ...cell, runtimeState: installed.automations[cellAutomationId(cell, h, naming)]?.runtimeState }))
        : [],
    [h, inventory, naming, parameters, installed, changes, ready],
  );
  return { installed, cells, error, loading: !ready || (!installed && !error) };
}

export function RecipesTab({ h }: { h: Hierarchy }) {
  return <RecipeRecords h={h} {...useRecipeCells(h)} />;
}

export function RecipesPanel({ h, houseOnly, onShowAll }: { h: Hierarchy; go?: (r: Route) => void; houseOnly?: boolean; onShowAll?: () => void }) {
  return <RecipeRecords h={h} {...useRecipeCells(h)} houseOnly={houseOnly} onShowAll={onShowAll} />;
}
