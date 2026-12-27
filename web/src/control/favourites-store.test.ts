import { describe, expect, it } from "vitest";

import type { PanelSettingsResponse } from "../../../shared/panel.ts";
import { addFavourite, createFavourites, moveFavourite, removeFavourite } from "./favourites-store.ts";

const ok = (favourites: string[]): PanelSettingsResponse => ({ ok: true, panel: { favourites } });

describe("favourites", () => {
  it("adds, removes and moves among those shown", () => {
    expect(addFavourite("light.b")(["light.a"])).toEqual(["light.a", "light.b"]);
    const full = Array.from({ length: 60 }, (_, i) => `light.${i}`);
    expect(addFavourite("light.new")(full)).toBe(full);
    expect(removeFavourite("light.a")(["light.a", "light.b"])).toEqual(["light.b"]);
    // light.gone isn't shown: it is stepped over.
    expect(moveFavourite("light.c", -1, ["light.a", "light.c"])(["light.a", "light.gone", "light.c"])).toEqual(["light.c", "light.gone", "light.a"]);
    expect(moveFavourite("light.a", -1, ["light.a"])(["light.a"])).toEqual(["light.a"]);
  });

  it("reads again and makes the same change when another phone saved first", async () => {
    let server = ["light.a"];
    let conflict = true;
    const writes: string[][] = [];
    const store = createFavourites(
      {
        read: async () => ok(server),
        write: async ({ favourites }) => {
          writes.push(favourites);
          if (conflict) {
            conflict = false;
            server = ["light.a", "light.theirs"];
            return { ok: false, error: "changed" };
          }
          return ok((server = favourites));
        },
      },
      () => {},
    );
    await store.load();
    await store.change(addFavourite("light.mine"));
    expect(writes.at(-1)).toEqual(["light.a", "light.theirs", "light.mine"]);
    expect(store.view.get()).toEqual(server);
  });

  it("goes back and says why when it can't be saved", async () => {
    const said: string[] = [];
    const store = createFavourites({ read: async () => ok(["light.a"]), write: async () => ({ ok: false, error: "No." }) }, (m) => void said.push(m));
    await store.load();
    await store.change(addFavourite("light.b"));
    expect(store.view.get()).toEqual(["light.a"]);
    expect(said).toEqual(["No."]);
  });
});
