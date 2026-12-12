import { describe, expect, it } from "vitest";
import { DEFAULT_NIGHT_ROUTE, nightRouteYaml } from "./floor-plan-night-route-yaml.ts";

const links = {
  contact: "binary_sensor.entry_contact",
  motion: "binary_sensor.destination_motion",
  illuminance: "sensor.destination_lux",
  strip: "light.destination_strip",
  main: "switch.destination_main",
  pause: "input_boolean.route_paused",
};

describe("night route YAML", () => {
  it("uses the picked entities and bounded predicates in a disabled strip-only recipe", () => {
    const yaml = nightRouteYaml(links, DEFAULT_NIGHT_ROUTE, false);
    expect(yaml).toContain("- id: taxis_night_route_destination_strip");
    expect(yaml).toContain("initial_state: false");
    expect(yaml).toContain('entity_id: binary_sensor.entry_contact\n      from: "off"\n      to: "on"');
    expect(yaml).toContain('entity_id: binary_sensor.destination_motion\n                  from: "off"\n                  to: "on"');
    expect(yaml).toContain("timeout: 20\n              continue_on_timeout: false");
    expect(yaml).toContain('entity_id: sun.sun\n              state: "below_horizon"');
    expect(yaml).toContain('entity_id: input_boolean.route_paused\n              state: "off"');
    expect(yaml).toContain('entity_id: switch.destination_main\n              state: "off"');
    expect(yaml).toContain("0 <= level < 20");
    expect(yaml).toContain("meter.last_reported | default(none), 0) <= 300");
    expect(yaml).toContain('stop: "Requires a verified route trigger"');
    expect(yaml?.match(/- action:.*/g)).toEqual(["- action: light.turn_on"]);
    expect(yaml).toContain("target:\n                entity_id: light.destination_strip");
    expect(yaml).not.toContain("already_open");
  });

  it("honors a verified reversed contact and optional already-open condition", () => {
    const yaml = nightRouteYaml(links, { windowSeconds: 30, luxThreshold: 10, allowAlreadyOpen: true }, true);
    expect(yaml).toContain('entity_id: binary_sensor.entry_contact\n      from: "on"\n      to: "off"');
    expect(yaml).toContain("id: already_open");
    expect(yaml).toContain("as_timestamp(door.last_changed, 0) > 30");
    expect(yaml?.match(/0 <= level < 10/g)).toHaveLength(2);
    expect(yaml?.match(/target:\s+entity_id: light.destination_strip/g)).toHaveLength(2);
  });

  it("rejects control text, unsupported entities, aliasing and thresholds outside the approved options", () => {
    for (const candidate of [
      { ...links, strip: "light.target\n  initial_state: true" },
      { ...links, main: "group.target" },
      { ...links, main: links.strip },
      { ...links, motion: links.contact },
      { ...links, pause: "" },
    ])
      expect(nightRouteYaml(candidate, DEFAULT_NIGHT_ROUTE, false)).toBeNull();
    expect(nightRouteYaml(links, { ...DEFAULT_NIGHT_ROUTE, luxThreshold: 31 }, false)).toBeNull();
  });
});
