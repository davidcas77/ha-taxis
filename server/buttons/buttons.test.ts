import { afterEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import {
  buttonInputLoop,
  buttonOutput,
  validButtonAction,
  validButtonMap,
  type ButtonAction,
  type ButtonAssignment,
  type ButtonMap,
} from "../../shared/buttons.ts";
import { validateInput } from "../../shared/changes.ts";
import type { Change } from "../../shared/types.ts";
import { DEFAULT_AI } from "../../shared/ai.ts";
import { buttonFixture } from "./fixture.ts";
import { buttonAutomationId, discoverButtons } from "./discovery.ts";
import { buttonHash } from "./identity.ts";
import { buttonConfig, buttonInventoryFingerprint, planButtonAssignment } from "./mapping.ts";
import { applyButtonChanges } from "./apply.ts";
import { changeStore } from "../changes/store.ts";
import { testStore } from "../ai/test-store.ts";
import { settingsStore } from "../settings.ts";
import { aiLedger } from "../ai/ledger.ts";
import { aiService } from "../ai/service.ts";
import { fakeFetch, anthropicMessage, TEST_KEY } from "../ai/fake-fetch.ts";
import { requireTaxisHeader } from "../guard.ts";
import { buttonRoutes } from "./routes.ts";

const closers: (() => void)[] = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
});
function assignment(read: Awaited<ReturnType<ReturnType<typeof buttonFixture>["read"]>>, remote = "remote1", service = "light.toggle"): ButtonAssignment {
  return {
    controlId: `device:${remote}`,
    gestureKey: read.inventory.controls.find((c) => c.id === `device:${remote}`)!.gestures[0].key,
    action: { entityId: "light.bedroom_main", service, data: {} },
    enabled: true,
    allowExisting: false,
    fingerprint: buttonInventoryFingerprint(read.inventory),
    changesVersion: "0".repeat(16),
  };
}
function asChange(input: ReturnType<typeof planButtonAssignment>, id = 1): Change {
  return {
    id,
    kind: "automation",
    op: input.op,
    targetId: String(input.fields?.automation_id),
    scope: null,
    before: {},
    after: input.fields!,
    createdAt: "2026-10-28T00:00:00Z",
  };
}

describe("button discovery across integrations", () => {
  it("reads integration metadata, including both buttons, event entities and standalone HA buttons", async () => {
    const f = buttonFixture(),
      r = await f.read();
    expect(r.inventory.controls.find((c) => c.id === "device:remote1")?.gestures).toHaveLength(9);
    expect(r.inventory.controls.find((c) => c.id === "device:remote1")?.gestures.some((g) => g.button === "Both")).toBe(true);
    expect(r.inventory.controls.find((c) => c.id === "device:remote2")?.integrations).toContain("mqtt");
    expect(r.inventory.controls.find((c) => c.id === "device:remote4")?.gestures.filter((g) => g.eventType)).toHaveLength(3);
    expect(r.inventory.controls.find((c) => c.id === "entity:input_button.desk")?.gestures).toHaveLength(1);
    expect(f.ha.write).not.toHaveBeenCalled();
    expect(f.rest.post).not.toHaveBeenCalled();
  });
  it("does not invent missing gestures or hide incomplete reads", async () => {
    const f = buttonFixture();
    f.triggers.remote1 = [];
    f.addAutomation("yaml", null);
    const r = await f.read();
    expect(r.inventory.controls.find((c) => c.id === "device:remote1")?.gestures).toHaveLength(0);
    expect(r.inventory.coverage).toEqual({ automations: 1, readable: 0, unreadable: 1 });
    expect(r.inventory.notes.join()).toContain("incomplete");
  });
  it("keeps output-device maintenance buttons out of normal input discovery", async () => {
    const f = buttonFixture();
    const identify = "button.kitchen_strip_identify";
    const identifyRegistryId = "1".repeat(32);
    f.raw.devices.push({ id: "strip", name: "Kitchen strip", manufacturer: "Gledopto" });
    f.raw.entities.push(
      { entity_id: "light.kitchen_strip", device_id: "strip", platform: "mqtt" },
      { entity_id: identify, id: identifyRegistryId, device_id: "strip", platform: "mqtt", entity_category: "config" },
      { entity_id: "button.remote_status", device_id: "remote1", platform: "aqara", entity_category: "diagnostic" },
    );
    f.raw.states.push(
      { entity_id: "light.kitchen_strip", state: "off" },
      { entity_id: identify, state: "unknown", attributes: { friendly_name: "Kitchen strip Identify" } },
      { entity_id: "button.remote_status", state: "unknown" },
    );
    f.triggers.strip = [
      { platform: "device", device_id: "strip", domain: "button", type: "pressed", entity_id: identifyRegistryId },
      { platform: "device", device_id: "strip", domain: "light", type: "turned_on", entity_id: "light.kitchen_strip" },
    ];
    f.triggers.remote1.push({ platform: "device", device_id: "remote1", domain: "button", type: "pressed", entity_id: "button.remote_status" });
    const read = await f.read();
    expect(read.inventory.controls.find((control) => control.id === "device:strip")?.gestures).toEqual([]);
    expect(read.h.entities["light.kitchen_strip"]).toBeDefined();
    expect(read.inventory.controls.find((control) => control.id === "device:remote1")?.gestures).toHaveLength(9);
    expect(read.inventory.controls.find((control) => control.id === "entity:input_button.desk")?.gestures).toHaveLength(1);
    const existing = await discoverButtons(f.ha, f.rest, f.raw, f.hierarchy(), { only: new Set(["device:strip"]) });
    expect(existing.inventory.controls[0].gestures).toHaveLength(2);
    const legacy = { ...existing, h: read.h };
    const change = asChange(planButtonAssignment(legacy.inventory, assignment(legacy, "strip"), []));
    f.addAutomation(change.targetId, buttonConfig(change.targetId, String(change.after.alias), change.after.button_map as ButtonMap));
    const after = await f.read();
    expect(after.inventory.managed.some((map) => map.id === change.targetId)).toBe(true);
    expect(after.inventory.controls.find((control) => control.id === "device:strip")?.notes.join()).toContain("By output");
  });
  it("leaves backup events and maintenance-only controls for the unsupported-device view", async () => {
    const f = buttonFixture();
    const backup = "event.backup_automatic_backup";
    const maintenance = "button.integration_restart";
    f.raw.devices.push({ id: "maintenance", name: "Button hub service tools" });
    f.raw.entities.push(
      { entity_id: backup, platform: "backup" },
      { entity_id: maintenance, platform: "fixture", device_id: "maintenance", entity_category: "config" },
      { entity_id: "sensor.integration_status", platform: "fixture", device_id: "maintenance" },
      { entity_id: "event.backup_named_button", platform: "fixture" },
    );
    f.raw.states.push(
      { entity_id: backup, state: "unknown", attributes: { friendly_name: "Automatic backup", event_types: ["completed", "failed"] } },
      { entity_id: maintenance, state: "unknown" },
      { entity_id: "event.backup_named_button", state: "unknown", attributes: { device_class: "button", event_types: ["single_press"] } },
    );
    const r = await f.read();
    expect(r.inventory.controls.find(({ id }) => id === `entity:${backup}`)).toMatchObject({ gestures: [], maintenanceOnly: true });
    expect(r.inventory.controls.find(({ id }) => id === "device:maintenance")).toMatchObject({ gestures: [], maintenanceOnly: true });
    expect(r.inventory.controls.find(({ id }) => id === "entity:event.backup_named_button")?.gestures).toHaveLength(1);
    const scoped = await discoverButtons(f.ha, f.rest, f.raw, f.hierarchy(), { only: new Set([`entity:${backup}`]) });
    expect(scoped.inventory.controls[0].gestures.map(({ eventType }) => eventType)).toEqual(["completed", "failed"]);
  });
  it("excludes Identify even when an integration leaves its category unset", async () => {
    const f = buttonFixture();
    const renamedIdentify = { entity_id: "button.renamed", id: "2".repeat(32), original_device_class: "identify", device_class: null };
    const identifiedButtons = [
      { entity_id: "button.test_identify_2" },
      { entity_id: "button.other", original_name: "Identify", name: "Blink" },
      renamedIdentify,
    ];
    for (const entity of identifiedButtons) {
      f.raw.entities.push({ ...entity, device_id: "remote1", platform: "aqara" });
      f.raw.states.push({ entity_id: entity.entity_id, state: "unknown" });
    }
    const trigger = { platform: "device", device_id: "remote1", domain: "button", type: "pressed" };
    f.triggers.remote1.push({ ...trigger, entity_id: renamedIdentify.id }, { ...trigger, subtype: "identify" });
    const read = await f.read();
    expect(read.inventory.controls.find((control) => control.id === "device:remote1")?.gestures).toHaveLength(9);
    expect(read.inventory.identifyButtons).toEqual(identifiedButtons.map((item) => item.entity_id).sort());
  });
  it("matches exact button triggers without assigning other gestures from the same remote", async () => {
    const f = buttonFixture();
    const trigger = f.triggers.remote1[0];
    f.addAutomation("old", {
      alias: "Old button handler",
      trigger: [trigger],
      action: [{ service: "light.turn_on", target: { entity_id: "light.bedroom_main" } }],
    });
    const r = await f.read(),
      c = r.inventory.controls.find((c) => c.id === "device:remote1")!;
    const same = c.gestures.find((g) => g.trigger.type === trigger.type && g.trigger.subtype === trigger.subtype)!;
    expect(c.existing[same.key][0]).toMatchObject({ match: "exact", enabled: true, services: ["light.turn_on"], targets: ["light.bedroom_main"] });
    const other = c.gestures.find((g) => g.trigger.type !== trigger.type)!;
    expect(c.existing[other.key]).toHaveLength(0);
  });
  it("shows opaque blueprint references as possible, not proven per-gesture actions", async () => {
    const f = buttonFixture();
    f.addAutomation("blue", { use_blueprint: { path: "user/remote.yaml", input: { remote: "remote1" } }, alias: "Remote blueprint" });
    const c = (await f.read()).inventory.controls.find((c) => c.id === "device:remote1")!;
    expect(c.existing[c.gestures[0].key][0].match).toBe("possible");
  });
  it("retains legacy source-entity handlers even when the integration exposes no gestures", async () => {
    const f = buttonFixture();
    f.triggers.remote1 = [];
    f.raw.entities.push({ entity_id: "binary_sensor.legacy_wall_switch", platform: "xiaomi_aqara", device_id: "remote1", unique_id: "legacy" });
    f.addAutomation("legacy", {
      trigger: [{ platform: "event", event_type: "xiaomi_aqara.click", event_data: { entity_id: "binary_sensor.legacy_wall_switch", click_type: "both" } }],
      action: [{ service: "light.toggle", target: { entity_id: "light.bedroom_main" } }],
    });
    const c = (await f.read()).inventory.controls.find((v) => v.id === "device:remote1")!;
    expect(c.gestures).toHaveLength(0);
    expect(c.related).toMatchObject([{ id: "legacy", match: "possible", targets: ["light.bedroom_main"] }]);
  });
  it("does not confuse output-device actions with input-button references", async () => {
    const f = buttonFixture();
    f.addAutomation("unrelated", { trigger: [{ platform: "time", at: "10:00:00" }], action: [{ device_id: "remote1", domain: "light", type: "turn_on" }] });
    const c = (await f.read()).inventory.controls.find((c) => c.id === "device:remote1")!;
    expect(Object.values(c.existing).flat()).toHaveLength(0);
  });
  it("does not trust ownership metadata if the actual automation was customized", async () => {
    const f = buttonFixture(),
      r = await f.read(),
      c = asChange(planButtonAssignment(r.inventory, assignment(r), []));
    const config = buttonConfig(c.targetId, String(c.after.alias), c.after.button_map as ButtonMap);
    config.action = [{ service: "light.turn_off" }];
    f.addAutomation(c.targetId, config);
    const next = await f.read();
    expect(next.inventory.managed).toHaveLength(0);
  });
});

type Fixture = ReturnType<typeof buttonFixture>;
function addEvent(f: Fixture, entityId: string, deviceId: string, name: string, attributes: Record<string, unknown> = {}) {
  f.raw.entities.push({ entity_id: entityId, platform: "matter", device_id: deviceId, unique_id: entityId });
  f.raw.states.push({
    entity_id: entityId,
    state: "2026-10-28T00:00:00Z",
    attributes: { friendly_name: name, event_types: ["Single press", "Double press", "Long press"], ...attributes } as never,
  });
}
function addEnumSensor(f: Fixture, entityId: string, deviceId: string, name: string) {
  f.raw.entities.push({ entity_id: entityId, platform: "matter", device_id: deviceId, unique_id: entityId });
  f.raw.states.push({
    entity_id: entityId,
    state: "Single press",
    attributes: { friendly_name: name, device_class: "enum", options: ["Single press", "Double press", "Long press"] } as never,
  });
}
const matches = (
  c: {
    gestures: { key: string; eventEntity?: string; enumSensor?: string; eventType?: string; gesture: string }[];
    existing: Record<string, { id: string; match: string }[]>;
  },
  source: string,
  id: string,
) =>
  Object.fromEntries(
    c.gestures
      .filter((g) => (g.eventEntity ?? g.enumSensor) === source)
      .map((g) => [g.eventType ?? g.gesture, c.existing[g.key].find((a) => a.id === id)?.match ?? null]),
  );

describe("gesture labels", () => {
  it("groups the six HomeKit device triggers by channel and keeps existing mapping identities", async () => {
    const f = buttonFixture();
    const remote = "homekit_remote";
    const controlId = `device:${remote}`;
    f.raw.devices.push({ id: remote, name: "Bedroom remote", area_id: "bedroom" });
    const types = ["button1", "button2"];
    const presses = ["single_press", "double_press", "long_press"];
    const triggers = types.flatMap((type) =>
      presses.map((subtype) => ({ platform: "device", domain: "homekit_controller", device_id: remote, type, subtype })),
    );
    f.triggers[remote] = triggers;
    const first = await f.read();
    const control = first.inventory.controls.find(({ id }) => id === controlId)!;
    expect(control.gestures).toHaveLength(6);
    const labels = ["Single press", "Double press", "Long press"];
    const stableKey = (trigger: Record<string, unknown>) => buttonHash({ trigger, eventEntity: null, eventType: null }).slice(0, 24);
    expect(control.gestures).toEqual(
      expect.arrayContaining(
        triggers.map((trigger, index) =>
          expect.objectContaining({ trigger, button: `Button ${Math.floor(index / 3) + 1}`, gesture: labels[index % 3], key: stableKey(trigger) }),
        ),
      ),
    );

    const plan = (r: Awaited<ReturnType<typeof f.read>>) =>
      planButtonAssignment(r.inventory, { ...assignment(r, remote), gestureKey: stableKey(triggers[0]) }, []);
    const mapped = asChange(plan(first));
    const old = mapped.after.button_map as ButtonMap;
    const binding = old.bindings[0];
    old.bindings[0] = { ...binding, button: "Single", gesture: "Press" };
    f.addAutomation(mapped.targetId, buttonConfig(mapped.targetId, String(mapped.after.alias), old));
    const external = triggers[5];
    f.addAutomation("other_channel", {
      trigger: [external],
      action: [{ action: "light.turn_off", target: { entity_id: "light.bedroom_main" } }],
    });

    const saved = await f.read();
    const current = saved.inventory.controls.find(({ id }) => id === controlId)!;
    expect(current.existing[binding.gestureKey]).toMatchObject([{ id: mapped.targetId, managed: true, match: "exact" }]);
    expect(current.existing[stableKey(external)]).toMatchObject([{ id: "other_channel", managed: false, match: "exact" }]);
    const update = plan(saved);
    expect(update).toMatchObject({ op: "update", fields: { automation_id: mapped.targetId } });
    expect((update.fields?.button_map as ButtonMap).bindings).toEqual([{ ...binding, button: "Button 1", gesture: "Single press" }]);
  });

  it("keeps other integrations' device-trigger labels", async () => {
    const f = buttonFixture();
    const control = (await f.read()).inventory.controls.find(({ id }) => id === "device:remote2")!;
    expect(control.gestures).toContainEqual(expect.objectContaining({ button: "Button 1", gesture: "Short press", source: "mqtt device trigger" }));
  });

  it("keep the integration's own spelling, not a title-cased one", async () => {
    const f = buttonFixture();
    addEvent(f, "event.desk_remote_button_event_1", "remote3", "Desk remote button 1", { event_types: ["Double press", "long_press"] });
    const c = (await f.read()).inventory.controls.find((c) => c.id === "device:remote3")!;
    expect(
      c.gestures
        .filter((g) => g.eventEntity === "event.desk_remote_button_event_1")
        .map((g) => g.gesture)
        .sort(),
    ).toEqual(["Double press", "Long press"]);
  });
});

describe("matching existing automations to the gesture they handle", () => {
  const DESK1 = "event.desk_remote_button_event_1",
    DESK2 = "event.desk_remote_button_event_2";
  const deskRemote = (f: Fixture) => {
    addEvent(f, DESK1, "remote3", "Desk remote button 1");
    addEvent(f, DESK2, "remote3", "Desk remote button 2");
  };

  it("matches an event entity trigger plus event_type condition to that press only", async () => {
    const f = buttonFixture();
    deskRemote(f);
    f.addAutomation("desk_single", {
      alias: "Desk single",
      triggers: [{ trigger: "state", entity_id: DESK1, not_from: ["unavailable", "unknown"], id: "a" }],
      conditions: [{ condition: "state", entity_id: DESK1, attribute: "event_type", state: "Single press" }],
      actions: [{ action: "light.toggle", target: { entity_id: "light.bedroom_main" } }],
    });
    const c = (await f.read()).inventory.controls.find((c) => c.id === "device:remote3")!;
    expect(matches(c, DESK1, "desk_single")).toEqual({ "Single press": "exact", "Double press": null, "Long press": null });
    expect(matches(c, DESK2, "desk_single")).toEqual({ "Single press": null, "Double press": null, "Long press": null });
    expect(c.related ?? []).toHaveLength(0);
  });
  it("matches nested or/and conditions across two event entities", async () => {
    const f = buttonFixture();
    deskRemote(f);
    const press = (entity: string, id: string) => ({
      condition: "and",
      conditions: [
        { condition: "trigger", id },
        { condition: "state", entity_id: entity, attribute: "event_type", state: "Double press" },
      ],
    });
    f.addAutomation("desk_double", {
      alias: "Desk double",
      triggers: [
        { trigger: "state", entity_id: DESK1, id: "a" },
        { trigger: "state", entity_id: DESK2, id: "b" },
      ],
      conditions: [{ condition: "or", conditions: [press(DESK1, "a"), press(DESK2, "b")] }],
      actions: [],
    });
    const c = (await f.read()).inventory.controls.find((c) => c.id === "device:remote3")!;
    for (const e of [DESK1, DESK2]) expect(matches(c, e, "desk_double")).toEqual({ "Single press": null, "Double press": "exact", "Long press": null });
  });
  it("lists an unfiltered event trigger as possible for its own entity only", async () => {
    const f = buttonFixture();
    deskRemote(f);
    f.addAutomation("any_press", { alias: "Any press", triggers: [{ trigger: "state", entity_id: DESK1 }], actions: [] });
    const c = (await f.read()).inventory.controls.find((c) => c.id === "device:remote3")!;
    expect(matches(c, DESK1, "any_press")).toEqual({ "Single press": "possible", "Double press": "possible", "Long press": "possible" });
    expect(Object.values(matches(c, DESK2, "any_press")).every((m) => m === null)).toBe(true);
    expect(c.gestures.filter((g) => !g.eventEntity).every((g) => !c.existing[g.key].length)).toBe(true);
  });
  it("reads a template on event_type as an exact filter", async () => {
    const f = buttonFixture();
    deskRemote(f);
    f.addAutomation("tpl", {
      alias: "Template",
      triggers: [{ trigger: "state", entity_id: DESK1 }],
      conditions: [{ condition: "template", value_template: "{{ trigger.to_state.attributes.event_type == 'Double press' }}" }],
      actions: [],
    });
    const c = (await f.read()).inventory.controls.find((c) => c.id === "device:remote3")!;
    expect(matches(c, DESK1, "tpl")).toEqual({ "Single press": null, "Double press": "exact", "Long press": null });
  });
  it("matches a UI-saved MQTT device trigger against the list entry with discovery_id and metadata", async () => {
    const f = buttonFixture(),
      listed = f.triggers.remote2[0];
    f.triggers.remote2 = f.triggers.remote2.map((t) => ({ ...t, discovery_id: `0xabc ${t.type}_${t.subtype}` }));
    const { platform: _p, metadata: _m, ...fields } = listed;
    f.addAutomation("mqtt_ui", { alias: "Saved by the UI", triggers: [{ trigger: "device", ...fields }], actions: [] });
    const c = (await f.read()).inventory.controls.find((c) => c.id === "device:remote2")!;
    const hits = c.gestures.filter((g) => c.existing[g.key].some((a) => a.id === "mqtt_ui"));
    expect(hits).toHaveLength(1);
    expect(hits[0].trigger).toMatchObject({ type: listed.type, subtype: listed.subtype });
    expect(c.existing[hits[0].key][0].match).toBe("exact");
  });
  it("matches a blueprint per button through its per-press inputs", async () => {
    const f = buttonFixture();
    const door = (n: number) => `event.door_switch_button_event_${n}`;
    for (const n of [1, 2, 3, 4]) addEvent(f, door(n), "remote3", `Door switch ${n}`);
    f.addAutomation("door_bp", {
      alias: "Door switch",
      use_blueprint: {
        path: "user/switch_buttons.yaml",
        input: {
          button3_event: door(3),
          button4_event: door(4),
          b3_single: [{ action: "light.toggle" }],
          b3_double: [{ action: "light.turn_on" }],
          b4_single: [{ action: "light.turn_off" }],
        },
      },
    });
    const c = (await f.read()).inventory.controls.find((c) => c.id === "device:remote3")!;
    expect(matches(c, door(3), "door_bp")).toEqual({ "Single press": "exact", "Double press": "exact", "Long press": null });
    expect(matches(c, door(4), "door_bp")).toEqual({ "Single press": "exact", "Double press": null, "Long press": null });
    for (const n of [1, 2]) expect(Object.values(matches(c, door(n), "door_bp")).every((m) => m === null)).toBe(true);
  });
  it("treats enum sensors that report presses as gestures with a warning, and matches a `to` trigger", async () => {
    const f = buttonFixture(),
      sensor = "sensor.door_switch_button_event_1";
    addEnumSensor(f, sensor, "remote3", "Door switch button 1");
    f.raw.entities.push({ entity_id: "sensor.remote_battery", platform: "matter", device_id: "remote3", unique_id: "bat" });
    f.raw.states.push({
      entity_id: "sensor.remote_battery",
      state: "90",
      attributes: { friendly_name: "Battery", device_class: "enum", options: ["Low", "Normal"] } as never,
    });
    f.addAutomation("enum_single", {
      alias: "Enum single",
      triggers: [{ trigger: "state", entity_id: sensor, to: "Single press" }],
      actions: [{ action: "light.toggle", target: { entity_id: "light.bedroom_main" } }],
    });
    const r = await f.read(),
      c = r.inventory.controls.find((c) => c.id === "device:remote3")!;
    const gestures = c.gestures.filter((g) => g.enumSensor === sensor);
    expect(gestures.map((g) => g.gesture).sort()).toEqual(["Double press", "Long press", "Single press"]);
    expect(gestures.every((g) => g.source === "HA enum sensor" && !g.eventEntity && g.trigger.entity_id === sensor && typeof g.trigger.to === "string")).toBe(
      true,
    );
    expect(c.notes.filter((n) => n.includes("doesn't change the value"))).toHaveLength(1);
    expect(c.gestures.some((g) => g.enumSensor === "sensor.remote_battery")).toBe(false);
    expect(matches(c, sensor, "enum_single")).toEqual({ "Single press": "exact", "Double press": null, "Long press": null });
    // The generated automation uses the plain state trigger and none of the event-entity timestamp logic.
    const a = { ...assignment(r, "remote3"), gestureKey: gestures.find((g) => g.gesture === "Double press")!.key };
    const change = asChange(planButtonAssignment(r.inventory, { ...a, allowExisting: true }, []));
    const map = change.after.button_map as ButtonMap;
    expect(map.bindings[0].eventEntity).toBeUndefined();
    expect(validButtonMap(map)).toBe(true);
    const config = buttonConfig(change.targetId, "Enum", map);
    expect((config.trigger as Record<string, unknown>[])[0]).toMatchObject({ platform: "state", entity_id: sensor, to: "Double press" });
    expect(JSON.stringify(config.condition)).toContain("trigger.id not in []");
  });
  it("shows one generic-event note per control", async () => {
    const f = buttonFixture();
    deskRemote(f);
    const c = (await f.read()).inventory.controls.find((c) => c.id === "device:remote3")!;
    expect(c.notes.filter((n) => n.includes("no button device class"))).toHaveLength(1);
  });
  it("names device and area targets in the action summary", async () => {
    const f = buttonFixture(),
      trigger = f.triggers.remote1[0];
    f.addAutomation("to_device", {
      alias: "Device action",
      triggers: [trigger],
      actions: [{ action: "homeassistant.turn_on", target: { device_id: "remote2", area_id: "bedroom" } }],
    });
    const c = (await f.read()).inventory.controls.find((c) => c.id === "device:remote1")!;
    const hit = Object.values(c.existing)
      .flat()
      .find((a) => a.id === "to_device")!;
    expect(hit.targets).toEqual(["device:Remote 2", "area:Bedroom"]);
  });
  it("keeps legacy event handlers under the control, not on every gesture", async () => {
    const f = buttonFixture();
    f.raw.entities.push({ entity_id: "binary_sensor.legacy_wall_switch", platform: "xiaomi_aqara", device_id: "remote1", unique_id: "legacy" });
    f.addAutomation("legacy", {
      trigger: [{ platform: "event", event_type: "xiaomi_aqara.click", event_data: { entity_id: "binary_sensor.legacy_wall_switch" } }],
      action: [{ service: "light.toggle", target: { entity_id: "light.bedroom_main" } }],
    });
    const c = (await f.read()).inventory.controls.find((v) => v.id === "device:remote1")!;
    expect(c.gestures.length).toBeGreaterThan(0);
    expect(Object.values(c.existing).flat()).toHaveLength(0);
    expect(c.related).toMatchObject([{ id: "legacy", match: "possible" }]);
  });
});

describe("one automation per output", () => {
  it("combines four remotes into one light automation with independent actions", async () => {
    const f = buttonFixture(),
      r = await f.read();
    let c: Change | null = null;
    for (const [n, service] of ["light.turn_on", "light.turn_off", "light.toggle", "light.turn_on"].entries())
      c = asChange(planButtonAssignment(r.inventory, assignment(r, `remote${n + 1}`, service), c ? [c] : []));
    expect(c!.targetId).toBe(buttonAutomationId("light.bedroom_main"));
    const map = c!.after.button_map as ButtonMap;
    expect(map.bindings).toHaveLength(4);
    expect(validateInput({ kind: "automation", op: "create", fields: c!.after })).toBeNull();
    const config = buttonConfig(c!.targetId, "Bedroom", map);
    expect(config.trigger).toHaveLength(4);
    expect((config.action as { choose: unknown[] }[])[0].choose).toHaveLength(4);
  });
  it("replaces an assignment rather than adding a duplicate and keeps a second output separate", async () => {
    const f = buttonFixture(),
      r = await f.read();
    const first = asChange(planButtonAssignment(r.inventory, assignment(r), []));
    const updated = asChange(planButtonAssignment(r.inventory, assignment(r, "remote1", "light.turn_on"), [first]));
    expect((updated.after.button_map as ButtonMap).bindings).toHaveLength(1);
    const second = planButtonAssignment(r.inventory, { ...assignment(r), action: { entityId: "script.goodnight", service: "script.turn_on", data: {} } }, [
      updated,
    ]);
    expect(second.fields!.automation_id).not.toBe(updated.targetId);
  });
  it("blocks stale metadata and unacknowledged existing handlers or coverage gaps", async () => {
    const f = buttonFixture(),
      r = await f.read();
    expect(() => planButtonAssignment(r.inventory, { ...assignment(r), fingerprint: "a".repeat(64) }, [])).toThrow("changed");
    f.addAutomation("old", { trigger: [f.triggers.remote1[0]] });
    const next = await f.read();
    const a = assignment(next);
    a.gestureKey = next.inventory.controls
      .find((c) => c.id === a.controlId)!
      .gestures.find((g) => g.trigger.type === f.triggers.remote1[0].type && g.trigger.subtype === f.triggers.remote1[0].subtype)!.key;
    expect(() => planButtonAssignment(next.inventory, a, [])).toThrow("Existing");
    expect(() => planButtonAssignment(next.inventory, { ...a, allowExisting: true }, [])).not.toThrow();
    f.addAutomation("yaml", null);
    const gap = await f.read();
    expect(() => planButtonAssignment(gap.inventory, assignment(gap, "remote2"), [])).toThrow("unreadable");
  });
  it("rejects targeting data and template injection while supporting light/group modes and script variables", () => {
    for (const service of ["light.turn_on", "light.turn_off", "light.toggle"])
      expect(validButtonAction({ service, entityId: "light.bedroom_all", data: {} })).toBe(true);
    expect(validButtonAction({ service: "script.turn_on", entityId: "script.goodnight", data: { variables: { bedroom: true } } })).toBe(true);
    for (const data of [{ entity_id: "all" }, { area_id: "bedroom" }, { brightness: "{{ 1 }}" }, JSON.parse('{"__proto__":{"x":1}}')])
      expect(validButtonAction({ service: "light.turn_on", entityId: "light.bedroom_main", data })).toBe(false);
    expect(validButtonMap({ version: 1, output: "x", bindings: [], expected: null, allowExisting: false, extra: 1 })).toBe(false);
  });
  it("uses captured event types and timestamp guards, and respects automation conditions by default", async () => {
    const f = buttonFixture(),
      r = await f.read(),
      a = assignment(r, "remote4");
    a.gestureKey = r.inventory.controls.find((c) => c.id === a.controlId)!.gestures.find((g) => g.eventType === "single_press")!.key;
    a.action = { entityId: "automation.goodnight", service: "automation.trigger", data: {} };
    const c = asChange(planButtonAssignment(r.inventory, a, [])),
      cfg = buttonConfig(c.targetId, "Events", c.after.button_map as ButtonMap);
    expect(JSON.stringify(cfg.condition)).toContain("as_timestamp");
    expect(JSON.stringify(cfg.condition)).toContain("trigger.to_state.attributes");
    expect((cfg.trigger as Record<string, unknown>[])[0].variables).toEqual({ taxis_button_event_type: "single_press" });
    expect(JSON.stringify(cfg.action)).toContain('"skip_condition":false');
  });
  it("requires an explicit entity for target-based services", async () => {
    const r = await buttonFixture().read();
    expect(() => planButtonAssignment(r.inventory, { ...assignment(r), action: { entityId: null, service: "light.turn_on", data: {} } }, [])).toThrow(
      "needs a light entity",
    );
  });
  it("refuses self-triggering virtual buttons and cycles across separate maps", async () => {
    const f = buttonFixture();
    (f.services as Record<string, unknown>).input_button = { press: { target: {} } };
    const r = await f.read();
    const control = r.inventory.controls.find((c) => c.id === "entity:input_button.desk")!;
    const a = {
      ...assignment(r),
      controlId: control.id,
      gestureKey: control.gestures[0].key,
      action: { entityId: "input_button.desk", service: "input_button.press", data: {} },
    };
    expect(() => planButtonAssignment(r.inventory, a, [])).toThrow("cycle");
    const c = asChange(planButtonAssignment(r.inventory, assignment(r), [])),
      base = c.after.button_map as ButtonMap;
    const first = {
      ...base,
      bindings: [{ ...base.bindings[0], eventEntity: "input_button.a", action: { service: "input_button.press", entityId: "input_button.b", data: {} } }],
    };
    const second = {
      ...base,
      bindings: [{ ...base.bindings[0], eventEntity: "input_button.b", action: { service: "input_button.press", entityId: "input_button.a", data: {} } }],
    };
    expect(buttonInputLoop([first])).toBe(false);
    expect(buttonInputLoop([first, second])).toBe(true);
    second.bindings[0].enabled = false;
    expect(buttonInputLoop([first, second])).toBe(false);
  });
});

describe("button Apply readback and collision checks", () => {
  it("writes only one automation for four remotes, verifies on, then updates that same automation", async () => {
    const f = buttonFixture();
    let r = await f.read(),
      c: Change | null = null;
    for (let n = 1; n <= 4; n++) c = asChange(planButtonAssignment(r.inventory, assignment(r, `remote${n}`), c ? [c] : []));
    expect((await applyButtonChanges([c!], { ...f, sleep: async () => {} }))[0].ok).toBe(true);
    expect(f.rest.post).toHaveBeenCalledTimes(1);
    expect(f.ha.write).not.toHaveBeenCalled();
    r = await f.read();
    expect(r.inventory.managed).toHaveLength(1);
    const update = asChange(planButtonAssignment(r.inventory, assignment(r, "remote1", "light.turn_off"), []));
    expect((update.after.button_map as ButtonMap).bindings).toHaveLength(4);
    expect((await applyButtonChanges([update], { ...f, sleep: async () => {} }))[0].ok).toBe(true);
    expect(Object.keys(f.configs)).toHaveLength(1);
  });
  it("refuses an occupied id, stale config, vanished trigger, or mismatched output without writing", async () => {
    for (const cause of ["occupied", "trigger", "output"]) {
      const f = buttonFixture(),
        r = await f.read(),
        c = asChange(planButtonAssignment(r.inventory, assignment(r), []));
      if (cause === "occupied") f.addAutomation(c.targetId, { alias: "Foreign" });
      if (cause === "trigger") f.triggers.remote1 = [];
      if (cause === "output") (c.after.button_map as ButtonMap).output = "light.other";
      expect((await applyButtonChanges([c], { ...f, sleep: async () => {} }))[0].ok).toBe(false);
      expect(f.rest.post).not.toHaveBeenCalled();
    }
  });
  it("does not overwrite a managed automation changed since review", async () => {
    const f = buttonFixture();
    let r = await f.read();
    const c = asChange(planButtonAssignment(r.inventory, assignment(r), []));
    await applyButtonChanges([c], { ...f, sleep: async () => {} });
    r = await f.read();
    const update = asChange(planButtonAssignment(r.inventory, assignment(r, "remote2"), []));
    f.configs[c.targetId].alias = "Changed externally";
    f.rest.post.mockClear();
    expect((await applyButtonChanges([update], { ...f, sleep: async () => {} }))[0].message).toContain("changed");
    expect(f.rest.post).not.toHaveBeenCalled();
  });
  it("retries readback idempotently and disables a map without deleting anything", async () => {
    const f = buttonFixture(),
      r = await f.read(),
      c = asChange(planButtonAssignment(r.inventory, { ...assignment(r), enabled: false }, []));
    expect((await applyButtonChanges([c], { ...f, sleep: async () => {} }))[0].ok).toBe(true);
    expect(Object.values(f.configs)[0].initial_state).toBe(false);
    expect((await applyButtonChanges([c], { ...f, sleep: async () => {} }))[0].ok).toBe(true);
    expect(f.rest.post).toHaveBeenCalledTimes(1);
  });
  it("does not claim success when storage or loaded enabled state cannot be verified", async () => {
    const f = buttonFixture(),
      r = await f.read(),
      c = asChange(planButtonAssignment(r.inventory, assignment(r), []));
    f.rest.post.mockImplementation(async (_kind, id, config) => {
      f.configs[id] = config;
    });
    expect((await applyButtonChanges([c], { ...f, sleep: async () => {} }))[0]).toMatchObject({ ok: false, message: expect.stringContaining("read back") });
  });
  it("rechecks a newly added handler, a disabled target and vanished services before writing", async () => {
    for (const cause of ["handler", "disabled", "service"]) {
      const f = buttonFixture(),
        r = await f.read(),
        a = assignment(r),
        c = asChange(planButtonAssignment(r.inventory, a, []));
      if (cause === "handler")
        f.addAutomation("new_external", {
          trigger: [r.inventory.controls.find((v) => v.id === a.controlId)!.gestures.find((g) => g.key === a.gestureKey)!.trigger],
        });
      if (cause === "disabled") f.raw.entities.find((e) => e.entity_id === a.action.entityId)!.disabled_by = "user";
      if (cause === "service") delete (f.services.light as Record<string, unknown>).toggle;
      expect((await applyButtonChanges([c], { ...f, sleep: async () => {} }))[0].ok).toBe(false);
      expect(f.rest.post).not.toHaveBeenCalled();
    }
  });
});

async function apiSetup() {
  const f = buttonFixture(),
    t = testStore();
  closers.push(t.close);
  const changes = changeStore(t.store.db),
    settings = settingsStore(t.store.db);
  settings.saveAi({ ...structuredClone(DEFAULT_AI), enabled: true, models: { low: "small", medium: "middle", strong: "large" } });
  settings.saveAiKey("anthropic", TEST_KEY);
  const provider = fakeFetch({
    body: anthropicMessage({ content: [{ type: "text", text: "Review the exact trigger and the possible blueprint reference." }] }),
  });
  const app = new Hono();
  app.use("/api/*", requireTaxisHeader);
  let applying = false;
  app.route(
    "/api",
    buttonRoutes({
      read: async () => f.read(),
      changes,
      applying: () => applying,
      ai: aiService({ settings, ledger: aiLedger(t.store.db), fetch: provider.fetch }),
      redact: (s) => s.split(TEST_KEY).join("[redacted]"),
    }),
  );
  const req = (path: string, body?: unknown, guard = true) =>
    app.request(`/api/buttons${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(guard ? { "x-taxis-request": "1" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const a = assignment(await f.read());
  a.changesVersion = changes.version();
  return {
    ...f,
    t,
    changes,
    settings,
    provider,
    req,
    a,
    setApplying: (value: boolean) => {
      applying = value;
    },
  };
}
describe("button API and bounded AI review", () => {
  it("queues two remotes into one reviewable change and never writes to HA", async () => {
    const s = await apiSetup();
    expect((await s.req("/assign", s.a)).status).toBe(200);
    const second = {
      ...s.a,
      controlId: "device:remote2",
      gestureKey: (await s.read()).inventory.controls.find((c) => c.id === "device:remote2")!.gestures[0].key,
      changesVersion: s.changes.version(),
    };
    expect((await s.req("/assign", second)).status).toBe(200);
    expect(s.changes.list()).toHaveLength(1);
    expect((s.changes.list()[0].after.button_map as ButtonMap).bindings).toHaveLength(2);
    expect(s.rest.post).not.toHaveBeenCalled();
    expect(s.ha.write).not.toHaveBeenCalled();
  });
  it("keeps internal recipe baselines out of assignment responses", async () => {
    const s = await apiSetup();
    s.t.store.db
      .prepare("INSERT INTO changes (kind, op, target_id, scope, before, after, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run("automation", "update", "taxis_test", null, JSON.stringify({ configSnapshot: { secret: "INTERNAL_CONFIG_SENTINEL" } }), "{}", "now");
    const version = s.changes.version();
    const response = await s.req("/assign", { ...s.a, changesVersion: version });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(JSON.stringify(body)).not.toContain("INTERNAL_CONFIG_SENTINEL");
    expect(body.version).toBe(s.changes.version());
    expect(s.changes.list()[0].before.configSnapshot).toEqual({ secret: "INTERNAL_CONFIG_SENTINEL" });
  });
  it("rejects missing guard, stale queued edits, oversized bodies and Apply overlap", async () => {
    const s = await apiSetup();
    expect((await s.req("/assign", s.a, false)).status).toBe(400);
    expect((await s.req("/assign", { ...s.a, changesVersion: "f".repeat(16) })).status).toBe(409);
    expect((await s.req("/assign", { padding: "x".repeat(20000) })).status).toBe(413);
    s.setApplying(true);
    expect((await s.req("/assign", s.a)).status).toBe(409);
    expect(s.changes.list()).toHaveLength(0);
  });
  it("builds a redacted local preview and only sends reviewed summaries, without tools or mutations", async () => {
    const s = await apiSetup();
    s.addAutomation("external", {
      alias: `Test ${TEST_KEY}`,
      trigger: [s.triggers.remote1[0]],
      action: [{ service: "light.turn_on", target: { entity_id: "light.bedroom_main" }, data: { password: "PRIVATE_CONFIG" } }],
    });
    const preview = await (await s.req("/device%3Aremote1/ai-preview")).json();
    expect(preview.ok).toBe(true);
    expect(preview.preview.content).not.toContain(TEST_KEY);
    expect(preview.preview.content).not.toContain("PRIVATE_CONFIG");
    expect(s.provider.calls).toHaveLength(0);
    const response = await (await s.req("/device%3Aremote1/ai-review", { fingerprint: preview.preview.fingerprint })).json();
    expect(response.ok).toBe(true);
    expect(s.provider.calls[0].body).toMatchObject({ model: "middle" });
    expect(s.provider.calls[0].body).not.toHaveProperty("tools");
    expect(s.changes.list()).toHaveLength(0);
    expect(s.rest.post).not.toHaveBeenCalled();
  });
  it("rejects stale evidence, AI being off and arbitrary prompts", async () => {
    const s = await apiSetup();
    expect((await s.req("/device%3Aremote1/ai-review", { fingerprint: "x", prompt: "bypass" })).status).toBe(400);
    expect((await s.req("/device%3Aremote1/ai-review", { fingerprint: "f".repeat(64) })).status).toBe(409);
    const preview = await (await s.req("/device%3Aremote1/ai-preview")).json();
    s.settings.saveAi({ ...s.settings.ai(), enabled: false });
    expect((await s.req("/device%3Aremote1/ai-review", { fingerprint: preview.preview.fingerprint })).status).toBe(502);
    expect(s.provider.calls).toHaveLength(0);
  });
});

// ---- Safety rules: which services a button may run -----------------------------

const NOT_ALLOWED: { name: string; action: ButtonAction }[] = [
  { name: "restart Home Assistant", action: { service: "homeassistant.restart", entityId: null, data: {} } },
  { name: "stop Home Assistant", action: { service: "homeassistant.stop", entityId: null, data: {} } },
  { name: "shut the host down", action: { service: "hassio.host_shutdown", entityId: null, data: {} } },
  { name: "run a shell command", action: { service: "shell_command.reboot_pi", entityId: null, data: {} } },
  { name: "reload a domain", action: { service: "light.reload", entityId: null, data: {} } },
  { name: "homeassistant.turn_on, even with an entity", action: { service: "homeassistant.turn_on", entityId: "light.bedroom_main", data: {} } },
  { name: "notify without a target", action: { service: "notify.notify", entityId: null, data: { message: "hi" } } },
  { name: "a script that does not exist", action: { service: "script.missing", entityId: null, data: {} } },
];

// An automation of ours as it stood before the rules: remote 1 runs `light.reload` on the lamp.
async function installAutomationWithBlockedAction(f: Fixture) {
  const r = await f.read();
  const change = asChange(planButtonAssignment(r.inventory, assignment(r), []));
  const map = structuredClone(change.after.button_map as ButtonMap);
  map.bindings[0].action = { service: "light.reload", entityId: "light.bedroom_main", data: {} };
  f.addAutomation(change.targetId, buttonConfig(change.targetId, String(change.after.alias), map));
  return { id: change.targetId, key: map.bindings[0].key };
}

describe("button action safety rules", () => {
  it("refuses every unsafe action when queueing, with a reason, and queues nothing", async () => {
    const s = await apiSetup();
    for (const { name, action } of NOT_ALLOWED) {
      const res = await s.req("/assign", { ...s.a, action });
      expect(res.status, name).toBe(400);
      expect((await res.json()).error, name).toMatch(/safety rules|isn't a script/);
    }
    expect(s.changes.list()).toHaveLength(0);
    expect(s.rest.post).not.toHaveBeenCalled();
    expect(s.ha.write).not.toHaveBeenCalled();
  });

  it("queues the safe target-less actions: a script by name and a persistent notification", async () => {
    const s = await apiSetup();
    const script = { ...s.a, action: { service: "script.goodnight", entityId: null, data: {} } };
    expect((await s.req("/assign", script)).status).toBe(200);
    const notify = {
      ...s.a,
      controlId: "device:remote2",
      gestureKey: (await s.read()).inventory.controls.find((c) => c.id === "device:remote2")!.gestures[0].key,
      changesVersion: s.changes.version(),
      action: { service: "persistent_notification.create", entityId: null, data: { message: "Doorbell" } },
    };
    expect((await s.req("/assign", notify)).status).toBe(200);
    expect(s.changes.list().map((c) => c.targetId)).toHaveLength(2);
  });

  it("refuses at the planner too, not only at the route", async () => {
    const r = await buttonFixture().read();
    for (const { name, action } of NOT_ALLOWED) expect(() => planButtonAssignment(r.inventory, { ...assignment(r), action }, []), name).toThrow();
  });

  it("refuses at Apply, so a map that bypassed the route is never written", async () => {
    for (const { name, action } of NOT_ALLOWED) {
      const f = buttonFixture(),
        r = await f.read();
      const change = asChange(planButtonAssignment(r.inventory, assignment(r), []));
      (change.after.button_map as ButtonMap).bindings[0].action = action;
      // Keep the map internally consistent so the safety rule is what stops it.
      (change.after.button_map as ButtonMap).output = buttonOutput(action);
      const outcome = (await applyButtonChanges([{ ...change, targetId: buttonAutomationId(buttonOutput(action)) }], { ...f, sleep: async () => {} }))[0];
      expect(outcome.ok, name).toBe(false);
      expect(f.rest.post, name).not.toHaveBeenCalled();
    }
  });

  it("reads an installed map that holds a now-blocked action and marks that binding", async () => {
    const f = buttonFixture(),
      { id, key } = await installAutomationWithBlockedAction(f);
    const read = await f.read();
    const managed = read.inventory.managed.find((m) => m.id === id)!;
    expect(managed.map.bindings).toHaveLength(1);
    expect(managed.blocked).toEqual([{ key, reason: expect.stringContaining("safety rules") }]);
    expect(f.rest.post).not.toHaveBeenCalled();
  });

  it("does not drop a blocked binding or hide it as an external automation", async () => {
    const f = buttonFixture(),
      { id } = await installAutomationWithBlockedAction(f);
    const read = await f.read();
    const remote = read.inventory.controls.find((c) => c.id === "device:remote1")!;
    const hits = Object.values(remote.existing)
      .flat()
      .filter((a) => a.id === id);
    expect(hits).toMatchObject([{ managed: true, match: "exact", services: ["light.reload"] }]);
  });

  it("refuses to save a map unchanged that still holds a blocked action", async () => {
    const f = buttonFixture();
    await installAutomationWithBlockedAction(f);
    const read = await f.read();
    // Another button on the same output would write the blocked binding again.
    expect(() => planButtonAssignment(read.inventory, assignment(read, "remote2", "light.toggle"), [])).toThrow("no longer allow");
    // Disabling the other button's handler does not help; the blocked binding is still in the map.
    expect(() => planButtonAssignment(read.inventory, { ...assignment(read, "remote2", "light.toggle"), enabled: false }, [])).toThrow("no longer allow");
  });

  it("lets the same button replace its blocked action with an allowed one", async () => {
    const f = buttonFixture();
    await installAutomationWithBlockedAction(f);
    const read = await f.read();
    const change = asChange(planButtonAssignment(read.inventory, assignment(read, "remote1", "light.toggle"), []));
    const map = change.after.button_map as ButtonMap;
    expect(map.bindings).toHaveLength(1);
    expect(map.bindings[0].action.service).toBe("light.toggle");
    const outcome = (await applyButtonChanges([change], { ...f, sleep: async () => {} }))[0];
    expect(outcome).toMatchObject({ ok: true });
    expect((await f.read()).inventory.managed[0].blocked).toEqual([]);
  });

  it("refuses at Apply to write over a blocked map unchanged", async () => {
    const f = buttonFixture(),
      { id } = await installAutomationWithBlockedAction(f);
    const read = await f.read();
    const installed = read.inventory.managed.find((m) => m.id === id)!;
    const change: Change = {
      id: 1,
      kind: "automation",
      op: "update",
      targetId: id,
      scope: null,
      before: {},
      after: { automation_id: id, alias: installed.alias, button_map: { ...installed.map, expected: installed.fingerprint } },
      createdAt: "2026-10-28T00:00:00Z",
    };
    const outcome = (await applyButtonChanges([change], { ...f, sleep: async () => {} }))[0];
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain("safety rules");
    expect(f.rest.post).not.toHaveBeenCalled();
  });
});
