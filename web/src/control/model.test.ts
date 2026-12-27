import { describe, expect, it } from "vitest";

import { EMPTY_INVENTORY } from "../../../shared/inventory.ts";
import type { LiveState } from "../../../shared/live.ts";
import type { PanelRoom } from "../../../shared/panel.ts";
import { expectationFor, question, roomLight, searchPanel, sliderTargets, switchTargets } from "./model.ts";

const light = (entityId: string, group?: true) => ({ entityId, name: entityId, domain: "light", deviceClass: null, ...(group ? { group } : {}) });
// targets: what buildPanel works out, here the single lamps, else the group.
const room = (lights: ReturnType<typeof light>[], lightGroup: string | null = null) => {
  const lamps = lights.filter((l) => !l.group).map((l) => l.entityId);
  return { lights, lightGroup, targets: lamps.length || !lightGroup ? lamps : [lightGroup] } as PanelRoom;
};
const dim = (s: string, brightness?: number): LiveState => ({ s, a: { supported_color_modes: ["brightness"], brightness }, c: 0 });
const accent = { ...EMPTY_INVENTORY, entities: { "light.strip": { light: "accent" } } } as unknown as typeof EMPTY_INVENTORY;

describe("a room's lights", () => {
  const r = room([light("light.ceiling"), light("light.strip"), light("light.all", true)], "light.all");

  it("turns on the main ones and off all of them, never naming the group", () => {
    expect(switchTargets(r, accent, true)).toEqual(["light.ceiling"]);
    expect(switchTargets(r, accent, false)).toEqual(["light.ceiling", "light.strip"]);
    expect(switchTargets(room([light("light.strip")]), accent, true)).toEqual(["light.strip"]);
    expect(switchTargets(room([light("light.all", true)], "light.all"), accent, true)).toEqual(["light.all"]);
  });

  it("dims the lights that are on, or the main ones when none is", () => {
    const off = (id: string) => ({ "light.ceiling": dim("off"), "light.strip": dim("off") })[id];
    expect(sliderTargets(r, accent, off)).toEqual(["light.ceiling"]);
    const on = (id: string) => ({ "light.ceiling": dim("off"), "light.strip": dim("on", 128) })[id];
    expect(sliderTargets(r, accent, on)).toEqual(["light.strip"]);
    expect(roomLight(r, on)).toMatchObject({ on: 1, brightness: 50, dimmable: true });
  });
});

describe("what a press asks and expects", () => {
  it("asks by name and room before unlocking or opening a garage", () => {
    const name = () => "Front door";
    const lock = { entityId: "lock.front", domain: "lock", deviceClass: null };
    expect(question("unlock", undefined, [lock], name, "Hallway")).toEqual({ confirm: true, question: "Unlock Front door in Hallway?" });
    expect(question("lock", undefined, [lock], name).confirm).toBe(false);
    const garage = { entityId: "cover.g", domain: "cover", deviceClass: "garage" };
    expect(question("position", 0, [garage], name).confirm).toBe(false);
    expect(question("position", 40, [garage], name).confirm).toBe(true);
  });

  it("expects states in the live stream's units", () => {
    expect(expectationFor("brightness", 40, "light", undefined)).toMatchObject({ s: "on", a: { brightness: 102 } });
    expect(expectationFor("volume", 30, "media_player", undefined)).toMatchObject({ a: { volume_level: 0.3 } });
    expect(expectationFor("play_pause", undefined, "media_player", { s: "playing", a: {}, c: 0 })).toMatchObject({ s: "paused" });
    expect(expectationFor("run", undefined, "scene", undefined)).toBeNull();
  });
});

describe("search", () => {
  const sections = { climate: [], covers: [], media: [], switches: [], locks: [], vacuums: [], scenes: [], automations: [] };
  const rooms = [{ name: "Kitchen", areaId: "kitchen", ...sections, lights: [light("light.main")] }] as unknown as PanelRoom[];
  const panel = { rooms, unplaced: [light("light.stair")] } as unknown as Parameters<typeof searchPanel>[0];

  it("finds rooms and controls by name, room or id, at most 20", () => {
    expect(searchPanel(panel, "kitch", (id) => id)).toMatchObject({ rooms: [{ areaId: "kitchen" }], controls: [{ control: { entityId: "light.main" } }] });
    expect(searchPanel(panel, "light.stair", (id) => id).controls).toHaveLength(1);
    expect(searchPanel(panel, "  ", (id) => id)).toEqual({ rooms: [], controls: [] });
    const many = { rooms: [], unplaced: Array.from({ length: 30 }, (_, i) => light(`light.l${i}`)) } as unknown as typeof panel;
    expect(searchPanel(many, "light", (id) => id).controls).toHaveLength(20);
  });
});
