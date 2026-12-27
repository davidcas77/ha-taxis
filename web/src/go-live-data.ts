// What the "Go live" page and the Home card work out from the hand-over rows. Pure.
import { isHouseRecipe } from "../../shared/blueprints.ts";
import { handoverKey, type HandoverActionResponse, type HandoverOther, type HandoverRow } from "../../shared/handover.ts";
import { RECIPE_LABEL, type RecipeCell } from "../../shared/recipes.ts";

export const roomName = (row: HandoverRow) => row.areaName ?? "Whole house";
export const jobName = (row: HandoverRow) => (row.recipe ? RECIPE_LABEL[row.recipe] : row.name);
export const nameList = (items: readonly { name: string }[]) => {
  const shown = items.slice(0, 5).map((item) => item.name);
  return `${shown.join(", ")}${items.length > 5 ? ` and ${items.length - 5} more` : ""}`;
};

export const LOST = "Taxis lost the connection while switching. It may still be going on.";
// api.call's two answers that are not the server's own: nothing arrived, or nothing readable.
export const answerLost = (result: HandoverActionResponse) =>
  !result.ok && /^(Couldn't reach the Taxis server\.|The Taxis server answered with HTTP )/.test(result.error);

export const sameJobOn = (row: HandoverRow) => row.others.filter((o) => o.match === "same-job" && o.state === "on");

// On already, without a hand-over, next to one that does the same job.
export const bothOn = (row: HandoverRow) => row.status === "live" && row.handedOver === null && sameJobOn(row).length > 0;

export type GroupKey = "interrupted" | "both" | "ready" | "blocked" | "live";
const GROUPS: readonly { key: GroupKey; title: string }[] = [
  { key: "interrupted", title: "Interrupted" },
  { key: "both", title: "Both are on" },
  { key: "ready", title: "Ready" },
  { key: "blocked", title: "Blocked" },
  { key: "live", title: "Live" },
];
export const groupRows = (rows: readonly HandoverRow[]) =>
  GROUPS.map((group) => ({ ...group, rows: rows.filter((row) => (bothOn(row) ? "both" : row.status) === group.key) })).filter((group) => group.rows.length > 0);

export const liveSummary = (rows: readonly HandoverRow[]) => ({
  total: rows.length,
  live: rows.filter((row) => row.status === "live").length,
  interrupted: rows.filter((row) => row.status === "interrupted").length,
});

// The ones the review offers a checkbox for. Buttons and remotes always stay on.
export const offered = (row: HandoverRow): HandoverOther[] => row.others.filter((o) => o.match !== "button" && o.state === "on");
export const defaultStandDown = (row: HandoverRow) =>
  offered(row)
    .filter((o) => o.match === "same-job")
    .map(handoverKey);

export function ago(iso: string, now: number = Date.now()): string {
  const minutes = Math.round((now - new Date(iso).getTime()) / 60_000);
  if (!(minutes >= 1)) return "just now";
  const [count, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 1440 ? [Math.floor(minutes / 60), "hour"] : [Math.floor(minutes / 1440), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

// The one most useful fact about a row.
export function factLine(row: HandoverRow, now: number = Date.now()): string {
  if (row.status === "interrupted") return ["The switch stopped halfway. Hand it back to return to your own automations.", ...row.blockers].join(" ");
  if (row.status === "blocked") return row.blockers.join(" ");
  if (bothOn(row)) return `Taxis and yours are both on: ${nameList(sameJobOn(row))}`;
  if (row.status === "live") {
    const ran = row.lastRun ? `Last ran ${ago(row.lastRun, now)}.` : "Hasn't run yet.";
    return row.handedOver ? `${ran} Handed over ${ago(row.handedOver.at, now)}.` : ran;
  }
  const mine = sameJobOn(row);
  if (mine.length) return `Yours now: ${nameList(mine)}`;
  const things = row.recipe === "motion_lights" || row.recipe === "exterior_lights" || row.recipe === "goodbye" ? "these lights" : "these things";
  const unsure = offered(row);
  if (unsure.length) return `Check first: ${nameList(unsure)} may also control ${things}`;
  if (row.warnings.length) return "Check the notes in the review";
  if (row.others.some((o) => o.match === "button" && o.state === "on")) return `Only your buttons and remotes also control ${things}`;
  return `Nothing else controls ${things}`;
}

// Room recipes that fit and aren't installed, those with nothing in the way first.
export const installable = (cells: readonly RecipeCell[]) =>
  cells
    .filter((cell) => cell.status === "ready" && cell.actionable && cell.wanted !== false && !isHouseRecipe(cell.recipe))
    .sort((a, b) => Number(a.controlledBy.length > 0) - Number(b.controlledBy.length > 0) || a.areaName.localeCompare(b.areaName));

// A recipe is installed switched on, so it then runs beside whatever already controls the same things.
export const installFact = (cell: Pick<RecipeCell, "controlledBy">) =>
  cell.controlledBy.length
    ? `Yours now: ${nameList(cell.controlledBy)}. Both will be on after installing. Then review it here.`
    : "Everything it needs is in the room.";
