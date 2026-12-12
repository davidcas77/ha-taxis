import { describe, expect, it } from "vitest";
import { ENTITY_DOMAINS, entityIdsIn } from "./health-scan.ts";

const ids = (config: unknown, extra: string[] = []) => [...entityIdsIn(config, new Set([...ENTITY_DOMAINS, ...extra]))].sort();

describe("dotted Home Assistant selectors", () => {
  it("keeps entity targets and nested references when a trigger or condition has a dotted name", () => {
    expect(
      ids({
        triggers: [
          { trigger: "event.received", target: { entity_id: ["event.live_button", "event.missing_button"] }, options: { event_type: ["pressed"] } },
          { platform: "event.received", target: { entity_id: "event.legacy_button" } },
        ],
        actions: [
          {
            choose: [
              {
                conditions: [{ condition: "and", conditions: [{ condition: "switch.is_on", target: { entity_id: "switch.lamp" } }] }],
                sequence: [{ action: "light.turn_on", target: { entity_id: "{{ states.light.table.entity_id }}" } }],
              },
            ],
          },
        ],
      }),
    ).toEqual(["event.legacy_button", "event.live_button", "event.missing_button", "light.table", "switch.lamp"]);
  });

  it("does not globally exclude names that also serve as trigger or condition selectors", () => {
    expect(ids({ entity_id: "event.received", entities: { "switch.is_on": "on" } })).toEqual(["event.received", "switch.is_on"]);
    expect(ids({ trigger: "{{ states.event.received.state }}", condition: "{{ states('switch.is_on') }}" })).toEqual(["event.received", "switch.is_on"]);
    expect(ids({ trigger: "event.unrecognized", condition: "switch.unrecognized", entity_id: "custom.missing" }, ["custom"])).toEqual([
      "custom.missing",
      "event.unrecognized",
      "switch.unrecognized",
    ]);
  });
});
