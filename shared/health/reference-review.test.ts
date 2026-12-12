import { describe, expect, it } from "vitest";
import { ENTITY_DOMAINS } from "../health-scan.ts";
import { referenceReview } from "./reference-review.ts";

describe("saved reference locations", () => {
  it("finds precise structured fields across old and new Home Assistant rule shapes", () => {
    const old = "binary_sensor.demo_entry_contact_old";
    const config = {
      triggers: [
        { trigger: "time", at: "06:00:00" },
        { trigger: "state", entity_id: [old] },
      ],
      conditions: [{ condition: "and", conditions: [{ condition: "state", entity_id: old, state: "on" }] }],
      actions: [
        {
          choose: [{ conditions: [{ condition: "state", entity_id: old }], sequence: [{ service: "homeassistant.turn_on", target: { entity_id: old } }] }],
          default: [{ service: "light.turn_on", data: { entity_id: "light.demo_missing" } }],
        },
      ],
    };

    expect(referenceReview(config, [old, "light.demo_missing"], ENTITY_DOMAINS)).toEqual({
      [old]: {
        locations: [
          { role: "trigger", path: "Trigger 2 · entity_id" },
          { role: "condition", path: "Condition 1 › Condition 1 · entity_id" },
          { role: "condition", path: "Action 1 › Choose 1 › Condition 1 · entity_id" },
          { role: "target", path: "Action 1 › Choose 1 › Action 1 · target · entity_id" },
        ],
        otherUses: false,
      },
      "light.demo_missing": {
        locations: [{ role: "target", path: "Action 1 › default › Action 1 · data · entity_id" }],
        otherUses: false,
      },
    });
    expect(config.triggers[1].entity_id).toEqual([old]);
  });

  it("keeps literal statements separate from references in templates and unsupported shapes", () => {
    const literal = "binary_sensor.demo_missing";
    const templateOnly = "sensor.demo_unreadable";
    const config = {
      trigger: { platform: "state", entity_id: literal },
      condition: { condition: "template", value_template: "{{ is_state('binary_sensor.demo_missing', 'on') }}" },
      action: [
        { action: "notify.demo", data: { message: "{{ states('sensor.demo_unreadable') }}" } },
        { action: "homeassistant.turn_on", target: { entity_id: [literal, "{{ states('sensor.demo_unreadable') }}"] } },
      ],
      use_blueprint: { input: { contact: literal } },
    };

    expect(referenceReview(config, [literal, templateOnly], ENTITY_DOMAINS)).toEqual({
      [literal]: { locations: [{ role: "trigger", path: "Trigger 1 · entity_id" }], otherUses: true },
      [templateOnly]: { locations: [], otherUses: true },
    });
  });
});
