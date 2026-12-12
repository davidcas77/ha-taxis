import { describe, expect, it } from "vitest";
import { buildHierarchy, type RawRegistry } from "../../server/model/hierarchy.ts";
import type { Change } from "../../shared/types.ts";
import { templateInputIds, templateInputStates } from "./helper-template-inputs-data.ts";

describe("Template input check", () => {
  it("finds distinct literal lookups in expressions and statements", () => {
    const source = `
      {% if is_state('binary_sensor.hall_occupied', 'on') %}
        {{ states.sensor.hall_temperature.state }}
        {{ state_attr("sensor.hall_temperature", "unit_of_measurement") }}
        {{ states['input_boolean.guest_mode'].state }}
      {% endif %}
    `;
    expect(templateInputIds(source)).toEqual(["binary_sensor.hall_occupied", "sensor.hall_temperature", "input_boolean.guest_mode"]);
  });

  it("leaves comments, strings, raw blocks, variable names and computed IDs for manual review", () => {
    const source = `
      is_state('binary_sensor.plain_text', 'on')
      {# {{ is_state('binary_sensor.commented', 'on') }} #}
      {% raw %}{{ states('binary_sensor.raw') }}{% endraw %}
      {{ "is_state('binary_sensor.example', 'on')" }}
      {{ states('sensor.room_' ~ number) }}
      {{ states[entity] }}
      {{ is_state(active_entity, 'on') }}
      {{ states.sensor. }}
    `;
    expect(templateInputIds(source)).toEqual([]);
  });

  it("separates missing, unavailable, disabled and unknown inputs from an actual Off reading", () => {
    const raw: RawRegistry = {
      config: {},
      floors: [],
      areas: [],
      devices: [],
      labels: [],
      entities: [{ entity_id: "binary_sensor.disabled", platform: "demo", disabled_by: "user" }],
      states: [
        { entity_id: "binary_sensor.off", state: "off", attributes: {} },
        { entity_id: "binary_sensor.offline", state: "unavailable", attributes: {} },
        { entity_id: "binary_sensor.unknown", state: "unknown", attributes: {} },
        { entity_id: "binary_sensor.restored", state: "unavailable", attributes: { restored: true } },
      ],
    };
    const h = buildHierarchy(raw, "2026-01-01T09:00:00Z");
    const stagedRename: Change = {
      id: 1,
      kind: "entity",
      op: "update",
      targetId: "binary_sensor.before_rename",
      scope: null,
      before: {},
      after: { new_entity_id: "binary_sensor.after_rename" },
      createdAt: h.fetchedAt,
    };
    const names = ["off", "missing", "offline", "disabled", "unknown", "restored", "before_rename", "after_rename"];
    expect(
      templateInputStates(
        h,
        names.map((name) => "binary_sensor." + name),
        [stagedRename],
      ).map(({ label }) => label),
    ).toEqual(["off", "Missing", "Unavailable", "Disabled", "Unknown", "Restored state", "Pending change", "Pending change"]);
  });
});
