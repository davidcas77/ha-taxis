import { describe, expect, it } from "vitest";

import { assessHouse, EMPTY_GUIDE } from "./guide.ts";
import { EMPTY_INVENTORY, setCounts, setRecipeWanted, type InventorySettings } from "./inventory.ts";
import { areaCodes, DEFAULT_NAMING } from "./naming.ts";
import { EMPTY_PARAMETERS } from "./parameters.ts";
import { automationIdFor, NOTHING_INSTALLED, type RecipeInstalled } from "./recipes.ts";
import { furnished, house } from "./room-possibilities.fixture.ts";
import type { Change } from "./types.ts";
import { automationsControlling, housePossibilities, type OwnControls, type RoomPossibilities } from "./room-possibilities.ts";

const own = (controls: Record<string, string[]> = {}, starts: Record<string, string[]> = {}): OwnControls => ({ controls, starts });

function possibilities(
  home = furnished(),
  {
    inventory = EMPTY_INVENTORY,
    installed = NOTHING_INSTALLED,
    controls = own(),
    changes = [],
  }: { inventory?: InventorySettings; installed?: RecipeInstalled | null; controls?: OwnControls; changes?: Change[] } = {},
) {
  const h = home.get();
  const context = { h, inventory, naming: DEFAULT_NAMING, parameters: EMPTY_PARAMETERS, installed, changes };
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
    const controls = own({ "automation.evening": ["light.living_lamp"] }, { "automation.evening": ["binary_sensor.living_pir"] });
    const room = possibilities(home, { controls }).get("living_room")!;
    expect(room.have.find((row) => row.id === "motion_lights")!.detail).toBe("Your automation “evening” looks like it does this.");
    expect(ids(room.now)).not.toContain("motion_lights");
  });

  it.each([
    ["sunset", ["sun.sun"]],
    ["button", ["event.living_button"]],
    ["unreadable triggers", undefined],
  ])("keeps Set up beside an automation with %s", (_, starts) => {
    const home = furnished();
    home.add("living_room", "automation.evening", "on");
    home.add("living_room", "event.living_button", "unknown", "button");
    const controls = own({ "automation.evening": ["light.living_lamp"] }, starts ? { "automation.evening": starts } : {});
    const room = possibilities(home, { controls }).get("living_room")!;
    const row = room.now.find((item) => item.id === "motion_lights")!;
    expect(row.action.label).toBe("Set up");
    expect(row.note).toBe("Your automation “evening” also controls these lights. Both would act.");
    expect(ids(room.have)).not.toContain("motion_lights");
  });

  it("neither claims nor warns about a motion automation that is off", () => {
    const home = furnished();
    home.add("living_room", "automation.evening", "off");
    const controls = own({ "automation.evening": ["light.living_lamp"] }, { "automation.evening": ["binary_sensor.living_pir"] });
    const room = possibilities(home, { controls }).get("living_room")!;
    expect(room.now.find((item) => item.id === "motion_lights")!.note).toBeUndefined();
    expect(ids(room.have)).not.toContain("motion_lights");
  });

  it("follows a sensor group, and never takes installed controllers as proof", () => {
    const home = furnished();
    home.add("living_room", "automation.evening", "on");
    home.add("living_room", "binary_sensor.living_any", "off", undefined, { entity_id: ["binary_sensor.living_pir"] });
    const controls = own({ "automation.evening": ["light.living_lamp"] }, { "automation.evening": ["binary_sensor.living_any"] });
    expect(ids(possibilities(home, { controls }).get("living_room")!.have)).toContain("motion_lights");
    const installed = { ...NOTHING_INSTALLED, controllers: { "light.living_all": [{ entityId: "automation.evening", name: "evening" }] } };
    const room = possibilities(home, { installed: installed as unknown as RecipeInstalled }).get("living_room")!;
    expect(ids(room.have)).not.toContain("motion_lights");
  });

  it("only says it looks done when motion and the sun both start it, and still offers Set up", () => {
    const home = furnished();
    home.add("living_room", "automation.evening", "on");
    home.add("living_room", "automation.night", "on");
    const controls = own(
      { "automation.evening": ["light.living_lamp"], "automation.night": ["light.living_ceiling"] },
      { "automation.evening": ["binary_sensor.living_pir", "sun.sun"], "automation.night": ["binary_sensor.living_pir"] },
    );
    const room = possibilities(home, { controls }).get("living_room")!;
    const row = room.have.find((item) => item.id === "motion_lights")!;
    expect(row.detail).toBe("Your automations “evening” and “night” look like they do this.");
    expect(row.action.label).toBe("Check");
    expect(row.second).toEqual({ label: "Set up anyway", target: { type: "setup", key: "motion_lights" } });
    expect(ids(room.now)).not.toContain("motion_lights");
  });

  it("opens Changes beside Check while a Taxis one is queued", () => {
    const home = furnished();
    home.add("living_room", "automation.evening", "on");
    const controls = own({ "automation.evening": ["light.living_lamp"] }, { "automation.evening": ["binary_sensor.living_pir"] });
    const code = areaCodes(home.get(), DEFAULT_NAMING).living_room.code;
    const changes = [
      { id: 1, kind: "automation", op: "create", targetId: automationIdFor("motion_lights", code), before: {}, after: {} },
    ] as unknown as Change[];
    const row = possibilities(home, { controls, changes })
      .get("living_room")!
      .have.find((item) => item.id === "motion_lights")!;
    expect(row.detail).toContain("A Taxis one is waiting in Changes.");
    expect(row.action.label).toBe("Check");
    expect(row.second).toEqual({ label: "Open Changes", target: { type: "changes" } });
  });

  it("has no second button where Set up is blocked, and still reports why", () => {
    const home = furnished();
    home.add("living_room", "automation.evening", "on");
    home.raw.states.find((state) => state.entity_id === "binary_sensor.living_pir")!.state = "unavailable";
    const controls = own({ "automation.evening": ["light.living_lamp"] }, { "automation.evening": ["binary_sensor.living_pir"] });
    const room = possibilities(home, { controls }).get("living_room")!;
    const row = room.have.find((item) => item.id === "motion_lights")!;
    expect(row.second).toBeUndefined();
    expect(room.check.map((item) => item.title)).toEqual(["Check living pir"]);
    expect(room.check[0].detail).toContain("Used by: Lights with motion.");
  });

  it("never takes an automation the page does not know for one that does it", () => {
    const controls = own({ "automation.fresh": ["light.living_lamp"] }, { "automation.fresh": ["binary_sensor.living_pir"] });
    const room = possibilities(furnished(), { controls }).get("living_room")!;
    expect(ids(room.have)).not.toContain("motion_lights");
    expect(room.now.find((item) => item.id === "motion_lights")!.note).toBe("A new automation also controls these lights. Both would act.");
  });

  it("names two of the other automations and counts the rest", () => {
    const home = furnished();
    for (const name of ["one", "two", "three"]) home.add("living_room", `automation.${name}`, "on");
    const controls = own(Object.fromEntries(["one", "two", "three"].map((name) => [`automation.${name}`, ["climate.living_ac"]])));
    const room = possibilities(home, { controls }).get("living_room")!;
    expect(room.now.find((item) => item.id === "area_climate")!.note).toBe(
      "Your automations “one”, “two” and 1 more also control this thermostat. Both would act.",
    );
  });

  it("offers Set up while saying the user's automations are not checked yet", () => {
    for (const controls of ["loading", "failed"] as const) {
      const room = possibilities(furnished(), { controls }).get("living_room")!;
      expect(room.now.find((row) => row.id === "motion_lights")!.note).toBe(
        controls === "loading" ? "Checking your own automations…" : "Taxis couldn't check your own automations.",
      );
    }
  });

  it("lists, for Set up, only automations that control what it would", () => {
    const home = furnished();
    home.add("living_room", "automation.evening", "on");
    home.add("living_room", "automation.heating", "on");
    const controls = own({ "automation.evening": ["light.living_lamp"], "automation.heating": ["climate.living_ac"] });
    const context = {
      h: home.get(),
      inventory: EMPTY_INVENTORY,
      naming: DEFAULT_NAMING,
      parameters: EMPTY_PARAMETERS,
      installed: NOTHING_INSTALLED,
      changes: [],
    };
    expect(automationsControlling(context, "living_room", "motion_lights", controls)!.map((item) => item.name)).toEqual(["evening"]);
    for (const key of ["left_open", "appliance_done", "leak_alert", "occupancy"] as const)
      expect(automationsControlling(context, "living_room", key, controls)).toBeNull();
  });

  it("says Used by for what is already there", () => {
    const home = furnished();
    home.raw.states.find((state) => state.entity_id === "binary_sensor.living_window_contact")!.state = "unavailable";
    const installed: RecipeInstalled = {
      ...NOTHING_INSTALLED,
      automations: { [automationIdFor("left_open", "living")]: { alias: null, path: null, input: {}, runtimeState: "on" } },
    };
    const detail = possibilities(home, { installed }).get("living_room")!.check[0].detail;
    expect(detail).toMatch(/Used by: Reminder for an open door or window\./);
    expect(detail).toMatch(/Needed for: Climate only when someone is in\./);
  });

  it("folds what a failed integration or a dead hub took into one row", () => {
    for (const cause of ["integration", "hub"] as const) {
      const home = furnished();
      const h = home.get();
      for (const id of ["binary_sensor.living_pir", "light.living_ceiling", "climate.living_ac"]) {
        h.entities[id].state = "unavailable";
        if (cause === "integration") h.entities[id].configEntryId = "bridge";
        else {
          h.entities[id].deviceId = `device_${id}`;
          h.devices[`device_${id}`] = { id: `device_${id}`, name: id, viaDeviceId: "hub", entityIds: [id], disabled: false } as never;
        }
      }
      h.configEntries.bridge = { id: "bridge", title: "Cellar bridge", domain: "mqtt", state: "setup_retry", disabledBy: null } as never;
      h.devices.hub = { id: "hub", name: "Cellar bridge", viaDeviceId: null, entityIds: [], disabled: false } as never;
      const room = possibilities({ ...home, get: () => h }).get("living_room")!;
      expect(room.check.map((row) => row.title)).toEqual(["Check Cellar bridge"]);
      expect(room.check[0].detail).toContain("3 devices from Cellar bridge aren't answering. Check Cellar bridge first.");
      expect(ids(room.more)).not.toContain("activity");
      expect(ids(room.more)).not.toContain("lights");
    }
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
