import type { Hierarchy } from "../../shared/types.ts";
import { deferredView } from "./deferred-view.tsx";
import { RECIPES, type AutomationTab, type Route } from "./route.ts";
import { Page, PageHeader, tabPanelId, Tabs } from "./ui.tsx";

const AutomationsList = deferredView("automations", async () => (await import("./automations-list.tsx")).AutomationsList);
const ButtonsPanel = deferredView("button mappings", async () => (await import("./buttons.tsx")).ButtonsPanel);
const RecipesPanel = deferredView("recipes", async () => (await import("./recipes.tsx")).RecipesPanel);
const GoLivePanel = deferredView("go live", async () => (await import("./go-live.tsx")).GoLivePanel);
const DescribePanel = deferredView("describe", async () => (await import("./describe.tsx")).DescribePanel);

const TABS: readonly { key: AutomationTab; label: string }[] = [
  { key: "all", label: "All" },
  { key: "live", label: "Go live" },
  { key: "buttons", label: "Buttons" },
  { key: "describe", label: "Describe" },
  { key: "recipes", label: "Ready-made" },
];

export function AutomationsPage(props: { h: Hierarchy; tab: AutomationTab; controlId: string | null; go: (r: Route) => void }) {
  const { tab, go } = props;
  return (
    <>
      <div className="shrink-0 px-4 pt-2 md:px-6">
        <div className="mx-auto min-w-0 max-w-7xl">
          <Tabs label="Automations" tabs={TABS} value={tab} onChange={(key) => key !== tab && go({ page: "automations", tab: key, controlId: null })} />
        </div>
      </div>
      <div id={tabPanelId("Automations")} role="tabpanel" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Panel {...props} />
      </div>
    </>
  );
}

function Panel({ h, tab, controlId, go }: { h: Hierarchy; tab: AutomationTab; controlId: string | null; go: (r: Route) => void }) {
  if (tab === "all") {
    return (
      <Page width="4xl">
        <AutomationsList h={h} go={go} />
      </Page>
    );
  }
  if (tab === "recipes") {
    return (
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-4 pb-4 pt-3 md:px-6 md:pb-6">
        <div className="mx-auto flex min-h-0 min-w-0 w-full max-w-7xl flex-1 flex-col">
          <RecipesPanel key={controlId} h={h} go={go} houseOnly={controlId === "house"} onShowAll={() => go(RECIPES)} />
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
        <GoLivePanel h={h} go={go} focusId={controlId} />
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
