import { GUIDE_IDEAS } from "../../shared/guide.ts";
import type { RecipeInstalled } from "../../shared/recipes.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { GuideOverview } from "./guide-instructions.tsx";
import { GuidePath } from "./guide-path.tsx";
import { HouseModes } from "./house-modes.tsx";
import type { Route } from "./route.ts";
import { Section } from "./ui.tsx";

export default function WholeHouseGuideContent({
  h,
  go,
  installed,
  recipeError,
  retry,
}: {
  h: Hierarchy;
  go: (route: Route) => void;
  installed: RecipeInstalled | null;
  recipeError: string | null;
  retry: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-5 border-t border-line px-3 py-4 sm:px-4">
      <GuideOverview go={go} />
      <GuidePath h={h} go={go} installed={installed} recipeError={recipeError} retryRecipes={retry} />
      <HouseModes h={h} go={go} />
      <Section id="home-ideas" title="Automation ideas">
        <ul className="grid gap-2 sm:grid-cols-2">
          {GUIDE_IDEAS.map((idea) => (
            <li key={idea.title} className="min-w-0 rounded-lg border border-line p-3 text-[13px]">
              <h3 className="font-medium">{idea.title}</h3>
              <p className="mt-1 text-xs text-muted">{idea.text}</p>
              <p className="mt-1 text-xs">{idea.implementation}</p>
              <a className="mt-2 inline-block text-xs text-accent hover:underline" href={idea.source} target="_blank" rel="noreferrer">
                Read the community discussion
              </a>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
