import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { Tile } from "./favourites.tsx";

const states: Record<string, string> = {};
vi.mock("./hooks.ts", () => ({
  usePanel: () => ({ act: vi.fn(), h: { entities: { "automation.a": { automationId: "taxis_draft_0123456789abcdef" } } } }),
  useStates: () => (id: string) => ({ s: states[id], a: {} }),
  useStatus: () => ({ loaded: true }),
  favourites: {},
}));

const tile = (state: string) => {
  states["automation.a"] = state;
  return renderToStaticMarkup(createElement(Tile, { control: { entityId: "automation.a", name: "A", domain: "automation", deviceClass: null } as never }));
};

it("offers a draft's tile Off when it is on, and no switch-on when it is off", () => {
  expect(tile("on")).toContain("<button");
  expect(tile("off")).not.toContain("<button");
});
