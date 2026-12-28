import { describe, expect, it } from "vitest";

import { assessHouse, EMPTY_GUIDE } from "./guide.ts";
import { EMPTY_INVENTORY, setCounts, setRecipeWanted, type InventorySettings } from "./inventory.ts";
import { DEFAULT_NAMING } from "./naming.ts";
import { EMPTY_PARAMETERS } from "./parameters.ts";
import { automationIdFor, NOTHING_INSTALLED, type RecipeInstalled } from "./recipes.ts";
import { furnished, house } from "./room-possibilities.fixture.ts";
import { housePossibilities, type OwnControls, type RoomPossibilities } from "./room-possibilities.ts";

function possibilities(
  home = furnished(),
  {
    inventory = EMPTY_INVENTORY,
    installed = NOTHING_INSTALLED,
    controls = {},
  }: { inventory?: InventorySettings; installed?: RecipeInstalled | null; controls?: OwnControls } = {},
) {
  const h = home.get();
  const context = { h, inventory, naming: DEFAULT_NAMING, parameters: EMPTY_PARAMETERS, installed, changes: [] };
  const areas = assessHouse(h, inventory, DEFAULT_NAMING, EMPTY_PARAMETERS, EMPTY_GUIDE, installed, []);
  return housePossibilities(context, areas, controls);
}
const ids = (rows: RoomPossibilities["now"]) => rows.map((row) => row.id);

describe("what a room can do", () => {
  it("offers what the devices allow without a room type or goals", () => {
    const room = possibilities().get("living_room")!;
    expect(ids(room.now)).toEqual(["motion_lights", "area_climate", "media_off", "left_open", "night"]);
    expect(room.have).toEqual([]);
    const lights = room.now[0];
    expect(lights.action).toEqual({ label: "Set up", target: { type: "setup", key: "motion_lights" } });
    expect(lights.detail).toMatch(/^With .*living pir/);
    expect(lights.detail).toMatch(/Makes \d+ helpers and 2 automations\.$/);
    expect(ids(room.more)).toEqual(["presence"]);
    expect(room.equipment).toContain("2 lights");
  });

  it("asks to check a silent sensor and never to buy another one", () => {
    const home = furnished();
    home.raw.states.find((state) => state.entity_id === "binary_sensor.living_pir")!.state = "unavailable";
    const room = possibilities(home).get("living_room")!;
    expect(room.check.map((row) => row.title)).toEqual(["Check living pir"]);
    expect(room.check[0].detail).toContain("It isn't reporting. Needed for: Lights with motion");
    expect(ids(room.now)).not.toContain("motion_lights");
    expect(ids(room.more)).not.toContain("activity");
    expect(ids(room.more)).not.toContain("presence");
  });

  it("says what to add when a kind of device is truly missing", () => {
    const home = house();
    home.add("living_room", "light.living_ceiling");
    home.add("bathroom", "fan.bathroom_fan");
    const all = possibilities(home);
    expect(ids(all.get("living_room")!.more)).toEqual(["activity"]);
    expect(all.get("living_room")!.more[0].detail).toContain("Gives: Lights with motion.");
    expect(ids(all.get("bathroom")!.more)).toEqual(["humidity", "leak"]);
    expect(all.get("living_room")!.now).toEqual([]);
  });

  it("does not suggest buying what may already belong to the room", () => {
    const home = house();
    home.add("living_room", "light.living_ceiling");
    home.add(null, "binary_sensor.living_room_motion", "off", "motion");
    const room = possibilities(home).get("living_room")!;
    expect(room.check.map((row) => row.title)).toEqual(["living room motion may belong here"]);
    expect(ids(room.more)).not.toContain("activity");
  });

  it("counts the user's own automation and leaves Taxis out of it", () => {
    const home = furnished();
    home.add("living_room", "automation.evening", "on");
    const room = possibilities(home, { controls: { "automation.evening": ["light.living_lamp"] } }).get("living_room")!;
    expect(room.have.find((row) => row.id === "motion_lights")!.detail).toBe("Your automation “evening” does this.");
    expect(ids(room.now)).not.toContain("motion_lights");
  });

  it("offers Set up while saying the user's automations are not checked yet", () => {
    const room = possibilities(furnished(), { controls: null }).get("living_room")!;
    expect(room.now.find((row) => row.id === "motion_lights")!.note).toBe("Taxis hasn't checked your own automations yet.");
  });

  it("claims nothing about installation when it could not be read", () => {
    const room = possibilities(furnished(), { installed: null }).get("living_room")!;
    expect(room.now.every((row) => row.action.target.type !== "setup")).toBe(true);
    expect(room.now.find((row) => row.id === "motion_lights")!.note).toBe("Taxis hasn't checked what is installed yet.");
  });

  it("lists what was turned off in one place", () => {
    const h = furnished().get();
    const inventory = setRecipeWanted(EMPTY_INVENTORY, "living_room", "media_off", false, h);
    const room = possibilities(furnished(), { inventory }).get("living_room")!;
    expect(room.off).toEqual(["Music and TV off in an empty room"]);
    expect(ids(room.now)).not.toContain("media_off");
  });

  it("shows an installed automation as there, with its state", () => {
    const home = furnished();
    const installed: RecipeInstalled = {
      ...NOTHING_INSTALLED,
      automations: { [automationIdFor("left_open", "living")]: { alias: null, path: null, input: {}, runtimeState: "unavailable" } },
    };
    const room = possibilities(home, { installed }).get("living_room")!;
    expect(room.have.find((row) => row.id === "left_open")!.detail).toContain("Home Assistant can't load it.");
  });

  it("does not offer lighting on a sensor that is left out, turned off for the room or not reporting", () => {
    const h = furnished().get();
    for (const inventory of [
      setCounts(h, EMPTY_INVENTORY, "binary_sensor.living_pir", false),
      setRecipeWanted(EMPTY_INVENTORY, "living_room", "motion_lights", false, h),
    ]) {
      expect(ids(possibilities(furnished(), { inventory }).get("living_room")!.now)).not.toContain("motion_lights");
    }
  });
});
