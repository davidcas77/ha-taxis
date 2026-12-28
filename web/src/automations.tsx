import type { Hierarchy } from "../../shared/types.ts";
import { deferredView } from "./deferred-view.tsx";
import { type AutomationTab, type Route } from "./route.ts";
import { Page, PageHeader } from "./ui.tsx";

const ButtonsPanel = deferredView("button mappings", async () => (await import("./buttons.tsx")).ButtonsPanel);
const RecipesPanel = deferredView("recipes", async () => (await import("./recipes.tsx")).RecipesPanel);
const GoLivePanel = deferredView("go live", async () => (await import("./go-live.tsx")).GoLivePanel);
const DescribePanel = deferredView("describe", async () => (await import("./describe.tsx")).DescribePanel);

// The existing route and deep links are shared, but each is a top-level page.
export function AutomationsPage({ h, tab, controlId, go }: { h: Hierarchy; tab: AutomationTab; controlId: string | null; go: (r: Route) => void }) {
  if (tab === "recipes") {
    return (
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-4 pb-4 pt-3 md:px-6 md:pb-6">
        <div className="mx-auto flex min-h-0 min-w-0 w-full max-w-7xl flex-1 flex-col">
          <RecipesPanel h={h} go={go} />
        </div>
      </main>
    );
  }
  if (tab === "describe") {
    return (
      <Page width="4xl">
        <DescribePanel h={h} go={go} />
      </Page>
    );
  }
  if (tab === "live") {
    return (
      <Page width="4xl">
        <GoLivePanel h={h} go={go} />
      </Page>
    );
  }
  return (
    <Page width="7xl">
      {tab === "buttons" && <PageHeader title="Buttons" />}
      <div className="flex min-w-0 flex-col gap-4">
        <ButtonsPanel h={h} controlId={controlId} go={go} />
      </div>
    </Page>
  );
}
