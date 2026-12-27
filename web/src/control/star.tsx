import { Star as StarIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { MAX_FAVOURITES } from "../../../shared/panel.ts";
import { addFavourite, removeFavourite } from "./favourites-store.ts";
import { favourites, say } from "./hooks.ts";

/** Keeps a control in the favourites. */
export function Star({ entityId, name }: { entityId: string; name: string }) {
  const on = useSyncExternalStore(favourites.view.subscribe, () => favourites.view.get()?.includes(entityId) ?? null);
  const toggle = () => {
    if (on) return void favourites.change(removeFavourite(entityId));
    if (favourites.view.get()!.length >= MAX_FAVOURITES) return say(`${MAX_FAVOURITES} favourites is the most. Remove one first.`);
    void favourites.change(addFavourite(entityId));
  };
  return (
    <button
      type="button"
      aria-pressed={on === true}
      aria-label={`Add ${name} to favourites`}
      disabled={on === null}
      onClick={toggle}
      className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-sunken disabled:opacity-50"
    >
      <StarIcon className={`size-5 ${on ? "fill-current text-accent" : ""}`} aria-hidden />
    </button>
  );
}
