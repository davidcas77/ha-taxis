import { describe, expect, it } from "vitest";

import { buildHierarchy } from "../server/model/hierarchy.ts";
import { floorPlanHistoryChannel } from "./floor-plan-link-history.ts";
import { roomMotionLightSignal } from "./room-motion-light.ts";
import { roomWalkthroughChannel } from "./room-walkthrough.ts";

// The motion-light, walk-through and link history checks go by the effective
// class, whether the user set it or the integration did.
describe("a sensor's device class in the room checks", () => {
  const sensor = (entity: { device_class?: string | null; original_device_class?: string }, live?: string) => {
    const h = buildHierarchy(
      {
        config: {},
        floors: [],
        areas: [{ area_id: "hall", name: "Hall" }],
        devices: [],
        labels: [],
        entities: [{ entity_id: "binary_sensor.pir", area_id: "hall", platform: "demo", ...entity }],
        states: [{ entity_id: "binary_sensor.pir", state: "off", attributes: live ? { device_class: live } : {} }],
      },
      "now",
    );
    return { h, item: h.entities["binary_sensor.pir"] };
  };
  // The class the user chose over the integration's "opening", as Home Assistant reports it.
  const chosen = (device_class: string) => sensor({ device_class, original_device_class: "opening" }, device_class);
  const checks = {
    "motion and light": ({ h, item }: ReturnType<typeof sensor>) => roomMotionLightSignal(h, "hall", item, "motion"),
    "walk-through": ({ h, item }: ReturnType<typeof sensor>) => roomWalkthroughChannel(h, "hall", item),
    "link history": ({ h, item }: ReturnType<typeof sensor>) => floorPlanHistoryChannel(h, item),
  };

  it.each([
    ["motion and light", "motion", true, false],
    ["walk-through", "motion", "motion", null],
    ["walk-through", "door", "contact", null],
    ["link history", "motion", "motion", null],
    ["link history", "door", "contact", null],
  ] as const)("%s counts a sensor set to %s and leaves out one set to vibration", (check, accepted, counted, left) => {
    expect(checks[check](chosen(accepted))).toBe(counted);
    expect(checks[check](chosen("vibration"))).toBe(left);
  });

  it("goes by the reported class when the setting is unset or unread, and counts nothing without one", () => {
    const results = (s: ReturnType<typeof sensor>) => Object.values(checks).map((check) => check(s));
    expect(results(sensor({ device_class: null }, "motion"))).toEqual([true, "motion", "motion"]);
    expect(results(sensor({}, "motion"))).toEqual([true, "motion", "motion"]);
    expect(results(sensor({}))).toEqual([false, null, null]);
  });
});
