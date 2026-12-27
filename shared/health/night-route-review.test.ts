import { describe, expect, it } from "vitest";
import { healthStates } from "../../server/health/assemble.ts";
import { buildHierarchy, type RawRegistry } from "../../server/model/hierarchy.ts";
import { EMPTY_INVENTORY } from "../inventory.ts";
import { DEFAULT_NAMING } from "../naming.ts";
import type { NightRouteReviewRequest } from "../night-route-review.ts";
import { EMPTY_PARAMETERS } from "../parameters.ts";
import type { Change } from "../types.ts";
import { reviewNightRoute } from "./lights.ts";
import type { HealthItem } from "./types.ts";

const now = Date.parse("2026-10-25T20:01:00Z");
const reported = "2026-10-25T20:00:00Z";
const route: NightRouteReviewRequest = {
  from: "hall",
  to: "bedroom",
  contact: "binary_sensor.entry_contact",
  motion: "binary_sensor.bedroom_motion",
  illuminance: "sensor.bedroom_lux",
  strip: "light.bedroom_strip",
  main: "light.bedroom_main",
  pause: "input_boolean.bedroom_pause",
};

function fixture(items: HealthItem[] = []) {
  const raw: RawRegistry = {
    config: {},
    floors: [],
    areas: [
      { area_id: "hall", name: "Hall" },
      { area_id: "bedroom", name: "Bedroom" },
    ],
    devices: [],
    entities: [],
    labels: [],
    states: [],
  };
  const add = (id: string, area: string | null, platform: string, state: string, attributes = {}) => {
    raw.entities.push({ entity_id: id, area_id: area, platform });
    raw.states.push({ entity_id: id, state, last_changed: reported, last_reported: reported, attributes });
  };
  add(route.contact, "hall", "demo", "off", { device_class: "door" });
  add(route.motion, "bedroom", "demo", "off", { device_class: "motion" });
  add(route.illuminance, "bedroom", "demo", "12", { device_class: "illuminance", unit_of_measurement: "lx" });
  add(route.strip, "bedroom", "demo", "off");
  add(route.main, "bedroom", "demo", "off");
  add(route.pause, null, "input_boolean", "off");
  add("sun.sun", null, "sun", "below_horizon");
  return {
    add,
    raw,
    run: (changes: Change[] = []) =>
      reviewNightRoute(
        {
          snapshot: { hierarchy: buildHierarchy(raw, reported), states: healthStates(raw.states), items, installed: null, notes: [] },
          inventory: EMPTY_INVENTORY,
          parameters: EMPTY_PARAMETERS,
          naming: DEFAULT_NAMING,
          now,
          changes,
        },
        route,
      ),
  };
}

const automation = (id: string, config: unknown): HealthItem => ({
  kind: "automation",
  id,
  entityId: `automation.${id}`,
  name: id,
  config,
  yaml: config === null,
});
const turnsOn = (target: unknown) => ({ actions: [{ action: "light.turn_on", target }] });

describe("strict night route coverage", () => {
  it("verifies selected entities against the live hierarchy and fails closed on stale or unknown sensor evidence", () => {
    const { run, raw } = fixture([automation("motion_notice", { triggers: [{ trigger: "state", entity_id: route.motion }] })]);
    expect(run()).toMatchObject({ ok: true, controllers: [], opaque: [], issues: [] });
    raw.states.find(({ entity_id }) => entity_id === route.illuminance)!.last_reported = "2026-10-25T19:50:00Z";
    raw.states.find(({ entity_id }) => entity_id === "sun.sun")!.state = "unknown";
    raw.entities.find(({ entity_id }) => entity_id === route.pause)!.platform = "template";
    expect(run()).toMatchObject({
      ok: true,
      issues: [
        "Home Assistant’s sun.sun needs a known horizon state.",
        "The illuminance entity needs a report from the last 5 minutes.",
        "Pause helper needs an active, individual Home Assistant entity.",
      ],
    });
  });

  it("retains the room recipe, group/area targets and an off controller that uses the proposal ID", () => {
    const { add, run } = fixture([
      automation("taxis_motion_lights_bedroom", { use_blueprint: { path: "taxis/motion_lights.yaml", input: { night_lights: ["light.room_group"] } } }),
      automation("area_lights", turnsOn({ area_id: "bedroom" })),
      automation("taxis_night_route_bedroom_strip", null),
    ]);
    add("light.room_group", null, "group", "off", { entity_id: [route.strip, route.main] });
    add("automation.taxis_motion_lights_bedroom", null, "automation", "off");
    add("automation.taxis_night_route_bedroom_strip", null, "automation", "off");
    expect(run()).toMatchObject({
      ok: true,
      opaque: [],
      controllers: [{ id: "area_lights" }, { id: "taxis_motion_lights_bedroom", state: "off" }, { id: "taxis_night_route_bedroom_strip", state: "off" }],
    });
  });

  it("knows the proposal's automation by its config id when its name gave it another entity id", () => {
    const { add, run } = fixture();
    add("automation.hall_to_bedroom_taxis", null, "automation", "off", { id: "taxis_night_route_bedroom_strip" });
    expect(run()).toMatchObject({ opaque: [], controllers: [{ entityId: "automation.hall_to_bedroom_taxis" }] });
  });

  it("withholds complete coverage for nested unknown light groups, dynamic actions, and YAML rules without IDs", () => {
    const { add, run } = fixture([
      automation("group_runner", turnsOn({ entity_id: "light.outer" })),
      automation("templated", { actions: [{ action: "{{ next_action }}" }] }),
      automation("templated_legacy", { actions: [{ service_template: "{{ next_action }}", target: { entity_id: route.strip } }] }),
      {
        kind: "scene",
        id: "unknown_lights",
        entityId: "scene.unknown_lights",
        name: "unknown_lights",
        yaml: false,
        config: { entities: { "light.inner": "on" } },
      },
    ]);
    add("light.outer", null, "group", "off", { entity_id: ["light.inner", route.main] });
    add("light.inner", null, "group", "unavailable");
    add("automation.yaml_rule", null, "automation", "on");
    expect(run()).toMatchObject({
      ok: true,
      controllers: [],
      opaque: [{ id: "automation.yaml_rule" }, { id: "group_runner" }, { id: "templated" }, { id: "templated_legacy" }, { id: "unknown_lights" }],
    });
  });

  it("finds targets inherited through labelled areas and devices and child devices", () => {
    const { raw, run } = fixture([
      automation("area_label", turnsOn({ label_id: "night_area" })),
      automation("device_label", turnsOn({ label_id: "night_device" })),
      automation("parent_device", turnsOn({ device_id: "parent" })),
    ]);
    raw.labels = [
      { label_id: "night_area", name: "Night area" },
      { label_id: "night_device", name: "Night device" },
    ];
    raw.areas.find(({ area_id }) => area_id === "bedroom")!.labels = ["night_area"];
    raw.devices = [
      { id: "parent", labels: ["night_device"] },
      { id: "child", via_device_id: "parent" },
    ];
    raw.entities.find(({ entity_id }) => entity_id === route.strip)!.device_id = "child";
    expect(run()).toMatchObject({ ok: true, controllers: [{ id: "area_label" }, { id: "device_label" }, { id: "parent_device" }], opaque: [] });
  });

  it("flags a pending device change that may invalidate the live links or controller targets", () => {
    const { raw, run } = fixture();
    raw.devices = [{ id: "strip-device", area_id: "bedroom" }];
    raw.entities.find(({ entity_id }) => entity_id === route.strip)!.device_id = "strip-device";
    const queued: Change = {
      id: 1,
      targetId: "strip-device",
      kind: "device",
      scope: null,
      op: "update",
      before: { area_id: "bedroom" },
      after: { area_id: "hall" },
      createdAt: reported,
    };
    expect(run([queued])).toMatchObject({
      ok: true,
      issues: ["Pending Changes may affect this route or its controllers. Review them and check the route again."],
    });
  });
});
