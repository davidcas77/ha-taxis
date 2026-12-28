import { Sparkles } from "lucide-react";
import { useRef } from "react";
import type { AssistantScope } from "../../shared/assistant.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { deferredView } from "./deferred-view.tsx";
import type { Route } from "./route.ts";

const AssistantSession = deferredView("Ask Taxis", async () => (await import("./assistant.tsx")).AssistantSession);

function assistantPage(route: Route): AssistantScope["page"] {
  if (route.page === "automations") return route.tab === "live" || route.tab === "describe" ? "recipes" : route.tab;
  if (route.page === "rooms" || route.page === "control") return "guide";
  if (route.page === "settings" && route.tab === "ai") return "ai-admin";
  return route.page;
}

function routeScope(route: Route, h: Hierarchy | null): AssistantScope {
  let areaId: string | null = null;
  if (route.page === "areas" && route.sel.kind === "area") areaId = route.sel.id;
  if (route.page === "guide" || route.page === "control") areaId = route.areaId;
  if (route.page === "organize" && route.id) {
    if (route.type === "entities") areaId = h?.entities[route.id]?.areaId ?? null;
    if (route.type === "devices") areaId = h?.devices[route.id]?.areaId ?? null;
    if (route.type === "spaces" && route.id.startsWith("area:")) areaId = route.id.slice(5);
  }
  const section = route.page === "areas" || route.page === "parameters" ? route.tab : route.page === "organize" ? route.type : "";
  return { page: assistantPage(route), section, areaId, includeData: false };
}

export function AskTaxis({
  route,
  h,
  go,
  open,
  setOpen,
}: {
  route: Route;
  h: Hierarchy | null;
  go: (r: Route) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  // On a phone the panel's controls need the corner: Tools has "Ask Taxis" there.
  const inTools = route.page === "control";
  const launcher = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const closeAssistant = () => {
    setOpen(false);
    if (launcher.current?.offsetParent !== null || !inTools) launcher.current?.focus();
    else document.querySelector<HTMLElement>('[aria-controls="tools-navigation"]')?.focus();
  };
  const scope = routeScope(route, h);
  return (
    <>
      <button
        ref={launcher}
        type="button"
        aria-label={open ? "Hide assistant" : "Ask Taxis"}
        aria-expanded={open}
        aria-controls="assistant-window"
        title="Ask Taxis"
        onClick={() => (open ? closeAssistant() : setOpen(true))}
        className={`fixed right-5 bottom-5 z-40 ${inTools ? "max-sm:hidden" : ""} flex size-12 items-center justify-center rounded-full border border-line bg-accent text-[var(--on-accent)] shadow-lg hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`}
      >
        <Sparkles className="size-6" aria-hidden />
      </button>
      {open && (
        <aside
          id="assistant-window"
          role="dialog"
          aria-label="Ask Taxis assistant"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              closeAssistant();
            }
          }}
          className="assistant-window overflow-hidden rounded-2xl border border-line bg-bg shadow-2xl"
        >
          <AssistantSession key={JSON.stringify(scope)} initialScope={scope} h={h} go={go} closeRef={close} onClose={closeAssistant} />
        </aside>
      )}
    </>
  );
}
