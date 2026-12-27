import { MAX_FAVOURITES, type PanelSettings, type PanelSettingsResponse } from "../../../shared/panel.ts";
import { cell } from "./store.ts";

// The favourites, kept on the server so every phone shows the same. A change is
// an edit of the list, so it can be made again on what another phone saved.

export type Edit = (list: string[]) => string[];

export const addFavourite =
  (id: string): Edit =>
  (list) =>
    list.includes(id) || list.length >= MAX_FAVOURITES ? list : [...list, id];

export const removeFavourite =
  (id: string): Edit =>
  (list) =>
    list.filter((x) => x !== id);

/** One step earlier or later among those shown: the list may hold some that aren't. */
export const moveFavourite =
  (id: string, by: -1 | 1, visible: readonly string[]): Edit =>
  (list) => {
    const other = visible[visible.indexOf(id) + by];
    const from = list.indexOf(id);
    const to = list.indexOf(other);
    if (from < 0 || to < 0 || !visible.includes(id)) return list;
    const out = [...list];
    [out[from], out[to]] = [out[to], out[from]];
    return out;
  };

export function createFavourites(
  api: { read: () => Promise<PanelSettingsResponse>; write: (panel: PanelSettings) => Promise<PanelSettingsResponse> },
  say: (message: string) => void,
) {
  let saved: string[] = [];
  let loaded = false;
  const pending: Edit[] = [];
  // What the page shows: null until read.
  const view = cell<string[] | null>(null);
  const show = () => view.set(loaded ? pending.reduce((list, edit) => edit(list), saved) : null);
  let chain = Promise.resolve();

  async function save(edit: Edit) {
    let answer = await api.write({ favourites: edit(saved) });
    if (!answer.ok) {
      // Another phone saved first: read again and make the same change there.
      const again = await api.read();
      if (again.ok) {
        saved = again.panel.favourites;
        answer = await api.write({ favourites: edit(saved) });
      }
    }
    if (answer.ok) saved = answer.panel.favourites;
    else say(answer.error);
    pending.shift();
    show();
  }

  return {
    view,
    async load() {
      // A read now would be older than what is being saved.
      if (pending.length) return;
      const answer = await api.read();
      if (!answer.ok) return say(answer.error);
      saved = answer.panel.favourites;
      loaded = true;
      show();
    },
    change(edit: Edit) {
      pending.push(edit);
      show();
      return (chain = chain.then(() => save(edit)));
    },
  };
}
