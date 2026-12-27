import { isHouseRecipe } from "../../shared/blueprints.ts";
import { areaCodes } from "../../shared/naming.ts";
import { automationIdFor, type RecipeCell, type RecipeStatus } from "../../shared/recipes.ts";
import { HOUSE_AUTOMATION_CODE } from "../../shared/recipes-house.ts";
import type { Hierarchy } from "../../shared/types.ts";

export const RECIPE_STATUS: Record<RecipeStatus, string> = {
  ready: "Ready to add to Changes",
  "out-of-date": "Out of date",
  "in-changes": "In changes",
  missing: "Missing requirements",
  installed: "Installed",
};

// The config id of the automation (or script) a cell is about; empty when a Space has none.
export function cellAutomationId(cell: RecipeCell, h: Hierarchy, naming: Parameters<typeof areaCodes>[1]): string {
  if (cell.targetId) return cell.targetId;
  if (cell.scope?.kind === "space") return "";
  if (cell.recipe === "announce" || cell.recipe === "goodbye") return `taxis_${cell.recipe}`;
  return automationIdFor(cell.recipe, isHouseRecipe(cell.recipe) ? HOUSE_AUTOMATION_CODE : (areaCodes(h, naming)[cell.areaId]?.code ?? cell.areaId));
}

// An installed automation that is switched off does nothing, so it says so.
export const installedOff = (cell: RecipeCell & { runtimeState?: string }) => cell.status === "installed" && cell.runtimeState === "off";
export const recipeStatusLabel = (cell: RecipeCell & { runtimeState?: string }) => (installedOff(cell) ? "Installed, off" : RECIPE_STATUS[cell.status]);
