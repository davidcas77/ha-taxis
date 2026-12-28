import { describe, expect, it } from "vitest";

import { normalizeLegacyHash } from "../../shared/route-hash.ts";
import {
  AI_SETTINGS,
  ALL_AUTOMATIONS,
  AREAS_HOME,
  BUTTONS,
  DESCRIBE,
  GO_LIVE,
  GUIDE,
  HOUSE_RECIPES,
  JEV_SETTINGS,
  RECIPES,
  ROOMS,
  SETTINGS,
  parseHash,
  toHash,
  type Route,
} from "./route.ts";

// The address bar is the app's router: every page must come back from its own hash.
const ROUTES: Route[] = [
  GUIDE,
  GO_LIVE,
  ALL_AUTOMATIONS,
  HOUSE_RECIPES,
  { page: "guide", areaId: "kitchen" },
  ROOMS,
  AREAS_HOME,
  { page: "areas", sel: { kind: "floor", id: "ground" }, tab: "overview" },
  { page: "areas", sel: { kind: "space", id: "new:label/a b" }, tab: "overview" },
  { page: "areas", sel: { kind: "area", id: "kitchen" }, tab: "overview" },
  { page: "areas", sel: { kind: "area", id: "kitchen" }, tab: "naming" },
  { page: "areas", sel: { kind: "area", id: "a b/c" }, tab: "devices-entities" },
  { page: "areas", sel: { kind: "unassigned" }, tab: "overview" },
  { page: "areas", sel: { kind: "loose" }, tab: "overview" },
  { page: "organize", type: "labels", id: null },
  { page: "organize", type: "entities", id: "light.desk" },
  { page: "organize", type: "spaces", id: "area:kitchen" },
  RECIPES,
  BUTTONS,
  { page: "automations", tab: "buttons", controlId: "device:abc" },
  { page: "parameters", tab: "capabilities" },
  { page: "parameters", tab: "safety" },
  { page: "health" },
  { page: "health", check: "references" },
  { page: "health", finding: "missing-reference:sensor.gone" },
  { page: "health", finding: "references:dashboard:a/b c" },
  { page: "health", part: "integrations" },
  { page: "health", part: "background" },
  { page: "changes" },
  SETTINGS,
  AI_SETTINGS,
  JEV_SETTINGS,
];

describe("route hashes", () => {
  it.each(ROUTES.map((r) => [toHash(r), r] as const))("%s opens the page it names", (hash, route) => {
    expect(parseHash(hash)).toEqual(route);
  });

  it("gives every page its own hash", () => {
    const hashes = ROUTES.map(toHash);
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it("names the new pages", () => {
    expect(toHash(ROOMS)).toBe("#rooms");
    expect(toHash(RECIPES)).toBe("#automations/recipes");
    expect(toHash(BUTTONS)).toBe("#automations/buttons");
    expect(toHash(SETTINGS)).toBe("#settings");
    expect(toHash(AI_SETTINGS)).toBe("#settings/ai");
  });
});

describe("old links", () => {
  const open = (hash: string) => parseHash(hash);

  it("open Recipes and Buttons as tabs of Automations", () => {
    expect(open("#recipes")).toEqual(RECIPES);
    expect(open("#parameters/recipes")).toEqual(RECIPES);
    expect(open("#buttons")).toEqual(BUTTONS);
    expect(open("#buttons/device%3Aabc")).toEqual({ page: "automations", tab: "buttons", controlId: "device:abc" });
  });

  it("open the AI administration as a tab of Settings", () => {
    expect(open("#ai-admin")).toEqual(AI_SETTINGS);
    expect(open("#ai")).toEqual(AI_SETTINGS);
  });

  it("open the Overview or the room for the control panel that is gone", () => {
    expect(open("#control")).toEqual(GUIDE);
    expect(open("#control/living%20room")).toEqual({ page: "guide", areaId: "living room" });
    expect(normalizeLegacyHash("#control")).toBe(toHash(GUIDE));
  });

  it("are rewritten in the address bar", () => {
    expect(normalizeLegacyHash("#recipes")).toBe(toHash(RECIPES));
    expect(normalizeLegacyHash("#ai-admin")).toBe(toHash(AI_SETTINGS));
  });

  it("keep the older Organize bookmarks working", () => {
    expect(open("#labels/abc")).toEqual({ page: "organize", type: "labels", id: "abc" });
    expect(open("#categories/script/x")).toEqual({ page: "organize", type: "category-script", id: "x" });
    expect(open("#devices")).toEqual({ page: "organize", type: "devices", id: null });
    expect(open("#area/kitchen/entities")).toEqual({ page: "areas", sel: { kind: "area", id: "kitchen" }, tab: "devices-entities" });
  });
});

describe("the home page", () => {
  it("is the Guide for an empty, bare or unknown hash", () => {
    for (const hash of ["", "#", "#nothing-here", "#settingsx"]) expect(parseHash(hash), hash).toEqual(GUIDE);
  });

  it("is the Guide for a mangled link", () => {
    expect(parseHash("#area/%E0%A4%A")).toEqual(GUIDE);
  });

  it("leaves #home for the whole house in Areas", () => {
    expect(parseHash("#home")).toEqual(AREAS_HOME);
    expect(toHash(AREAS_HOME)).toBe("#home");
  });

  it("falls back to the first tab of a page for an unknown tab", () => {
    expect(parseHash("#parameters/bogus")).toEqual({ page: "parameters", tab: "capabilities" });
    expect(parseHash("#automations/bogus")).toEqual(ALL_AUTOMATIONS);
    expect(parseHash("#settings/bogus")).toEqual(SETTINGS);
    expect(parseHash("#area/kitchen/bogus")).toEqual({ page: "areas", sel: { kind: "area", id: "kitchen" }, tab: "overview" });
    expect(parseHash("#health/bogus")).toEqual({ page: "health" });
    expect(parseHash("#health/finding")).toEqual({ page: "health" });
  });
});

describe("the Entities tab of what is in no area", () => {
  it("has its own link and leaves the plain one as it was", () => {
    expect(toHash(parseHash("#unassigned/entities"))).toBe("#unassigned/entities");
    expect(toHash(parseHash("#unassigned"))).toBe("#unassigned");
  });
});

it("opens Describe from its own link", () => {
  expect(parseHash("#automations/describe")).toEqual(DESCRIBE);
  expect(toHash(DESCRIBE)).toBe("#automations/describe");
});

it("opens the page of all automations, keeps the older links and links to a row", () => {
  expect(toHash(ALL_AUTOMATIONS)).toBe("#automations");
  expect(parseHash("#automations")).toEqual(ALL_AUTOMATIONS);
  expect(parseHash("#organize/automations")).toEqual(ALL_AUTOMATIONS);
  expect(normalizeLegacyHash("#organize/automations")).toBe("#automations");
  const list = { page: "organize", type: "automations", id: null } as const;
  expect(parseHash(toHash(list))).toEqual(list);
  expect(normalizeLegacyHash(toHash(list))).toBe(toHash(list));
  expect(parseHash("#organize/automations/automation.a")).toEqual({ ...list, id: "automation.a" });
  expect(parseHash("#automations/recipes")).toEqual(RECIPES);
  expect(parseHash(toHash(HOUSE_RECIPES))).toEqual(HOUSE_RECIPES);
  const row = { page: "automations", tab: "live", controlId: "taxis_x" } as const;
  expect(parseHash(toHash(row))).toEqual(row);
});
