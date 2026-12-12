import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { controlButtonMatrices } from "../../shared/button-matrix.ts";
import { existingForButtonCoexistence, findButtonControl, type ButtonGesture, type ButtonMap } from "../../shared/buttons.ts";
import { aqaraH2Probe } from "../ha/aqara-h2-probe.ts";
import { buildButtonAnalysis } from "./analysis.ts";
import { discoverButtons } from "./discovery.ts";
import { buttonFixture } from "./fixture.ts";
import { buttonConfig, buttonInventoryFingerprint, planButtonAssignment } from "./mapping.ts";

// Core's read-only blueprint/substitute response to the fixed sentinel inputs.
const PROBE = JSON.parse(readFileSync(new URL("./aqara-h2-probe.fixture.json", import.meta.url), "utf8"));
const PATH = "homeassistant/aqara_h2_router.yaml";
const HK = "device:homekit_piano";
const LAN = "device:lanlink_piano";
const SERIAL = "0123aBcDeF456789";
const PREFIX = "event.piano_h2";
const LIGHTS = ["light.kitchen_group", "light.living_group"];
const INPUT = "light.piano_strip";

function setup() {
  const f = buttonFixture();
  // Device names are unrelated to the unique registry serial proof.
  f.raw.devices.push(
    { id: "homekit_piano", name: "Piano switch", serial_number: SERIAL, identifiers: [["homekit_controller:accessory-id", "fixture-accessory"]] },
    { id: "lanlink_piano", name: "Aqara alias", identifiers: [["aqara_lanlink", `lumi.${SERIAL.toLowerCase()}`]] },
    { id: "another_piano", name: "Piano switch", identifiers: [["aqara_lanlink", "lumi.abcdef0123456789"]] },
    { id: "unrelated", name: "Piano switch", identifiers: [["wrong-namespace", `lumi.${SERIAL.toUpperCase()}`]] },
  );
  // Real shape: channels 1/2 only expose single press; channel 3 supports all
  // three; on one device channel 4 exposes only single despite the blueprint.
  for (let n = 1; n <= 4; n++) {
    const id = `${PREFIX}_${n}`;
    const eventTypes = n >= 3 ? ["single_press", "double_press", "long_press"] : ["single_press"];
    f.raw.entities.push({ entity_id: id, device_id: "homekit_piano", platform: "homekit_controller", original_name: `Switch Button${n}` });
    f.triggers.homekit_piano ??= [];
    f.triggers.homekit_piano.push(
      ...eventTypes.map((subtype) => ({
        platform: "device",
        device_id: "homekit_piano",
        domain: "homekit_controller",
        type: `button${n}`,
        subtype,
      })),
    );
    f.raw.states.push({
      entity_id: id,
      state: "unknown",
      attributes: {
        friendly_name: `Renamed Piano input ${n}`,
        device_class: "button",
        event_types: eventTypes,
      },
    });
  }
  for (const [id, name] of [
    [LIGHTS[0], "Kitchen lights"],
    [LIGHTS[1], "Living room lights"],
    [INPUT, "Piano strip"],
  ]) {
    f.raw.entities.push({ entity_id: id, platform: "fixture" });
    f.raw.states.push({ entity_id: id, state: "off", attributes: { friendly_name: name, ...(id !== INPUT && { entity_id: ["light.bedroom_main"] }) } });
  }
  f.triggers.lanlink_piano = [{ platform: "device", device_id: "lanlink_piano", domain: "aqara_lanlink", type: "button_double_press", subtype: "4" }];
  const config = {
    alias: "Piano router",
    use_blueprint: {
      path: PATH,
      input: {
        button1_entity: `${PREFIX}_1`,
        b1_single: [{ action: "script.smart_light_toggle", data: { target_light: INPUT, private: "never include this service data" } }],
        b3_single: [{ action: "{{ dynamic_piano_action }}" }],
        b3_double: [],
        b4_double: [{ action: "light.turn_off", target: { entity_id: LIGHTS } }],
      },
    },
  };
  f.addAutomation("route", config);
  const fixtureProbe = { substituted_config: structuredClone(PROBE) };
  const read = async (reply: unknown = fixtureProbe) => {
    const countProbe = vi.fn();
    const command = async <T>(type: string, payload?: Record<string, unknown>): Promise<T> => {
      if (type === "blueprint/substitute") {
        countProbe();
        expect(payload).toEqual(aqaraH2Probe());
        if (reply instanceof Error) throw reply;
        return reply as T;
      }
      return f.ha.command(type, payload);
    };
    const h = f.hierarchy();
    const result = await discoverButtons({ command }, f.rest, f.raw, h);
    const homekit = result.inventory.controls.find((control) => control.id === HK)!;
    return { ...result, h, homekit, countProbe };
  };
  return { f, read, config };
}

function key(gestures: ButtonGesture[], channel: number, type: string) {
  const gesture = gestures.find((g) => g.eventEntity === `${PREFIX}_${channel}` && g.eventType === type);
  if (!gesture) throw new Error("Expected an actual fixture gesture");
  return gesture.key;
}

describe("Aqara H2 router discovery", () => {
  it("associates only verified per-press actions with exact exposed HomeKit event sources", async () => {
    const { f, read, config } = setup();
    const r = await read();
    expect(r.aqaraH2RouterVerified).toBe(true);
    expect(r.countProbe).toHaveBeenCalledTimes(1);
    expect(r.evidence.find(({ id }) => id === "route")?.config).toEqual(config);
    const single = key(r.homekit.gestures, 1, "single_press");
    const double = key(r.homekit.gestures, 4, "double_press");
    expect(r.homekit.existing[single]).toMatchObject([{ id: "route", match: "exact", services: ["script.smart_light_toggle"], targets: [INPUT] }]);
    expect(r.homekit.existing[double]).toMatchObject([{ id: "route", match: "exact", services: ["light.turn_off"], targets: LIGHTS }]);
    for (const [channel, press] of [
      [2, "single_press"],
      [3, "double_press"],
      [4, "long_press"],
    ] as const)
      expect(r.homekit.existing[key(r.homekit.gestures, channel, press)]).toEqual([]);
    const lanGestures = r.homekit.gestures.filter(({ sourceControlId }) => sourceControlId === LAN);
    expect(lanGestures).toHaveLength(1);
    expect(r.homekit.existing[lanGestures[0].key]).toEqual([]);
    expect(r.homekit.gestures).toHaveLength(17);
    const { primary: matrix, homeKitEvents, aqaraLan } = controlButtonMatrices(r.homekit, []);
    expect(aqaraLan.buttons).toHaveLength(1);
    expect(matrix.buttons.map(({ label }) => label)).toEqual(["Button 1", "Button 2", "Button 3", "Button 4"]);
    expect(matrix.counts).toEqual({ assigned: 0, empty: 8 });
    const native = matrix.buttons[0].presses.get("Single press")!;
    expect(native).toHaveLength(1);
    expect(native[0].external).toEqual([]);
    const event = homeKitEvents.buttons[0].presses.get("Single press")!;
    expect(event.map(({ gesture }) => gesture.key)).toEqual([single]);
    expect(event[0].external).toHaveLength(1);
    expect(event[0].gesture.button).toBe("Renamed Piano input 1");

    const { analysis } = await buildButtonAnalysis(r.homekit, r);
    const handlers = (gestureKey: string) => analysis.gestures.find((gesture) => gesture.key === gestureKey)?.handlers;
    const eventAnalysis = analysis.gestures.find((gesture) => gesture.key === single);
    expect(eventAnalysis).toMatchObject({ button: "Renamed Piano input 1", sourceEntity: `${PREFIX}_1` });
    expect(eventAnalysis).not.toHaveProperty("physicalButton");
    expect(handlers(native[0].gesture.key)).toEqual([]);
    expect(handlers(single)).toMatchObject([
      {
        match: "exact",
        conditions: [expect.stringContaining("new state")],
        actions: [{ service: "script.smart_light_toggle", targets: [{ name: "Piano strip" }] }],
        notes: [expect.stringContaining("saved press"), expect.stringContaining("runtime")],
      },
    ]);
    expect(handlers(double)).toMatchObject([
      { match: "exact", actions: [{ service: "light.turn_off", targets: [{ name: "Kitchen lights" }, { name: "Living room lights" }] }] },
    ]);
    expect(handlers(key(r.homekit.gestures, 3, "single_press"))).toMatchObject([{ actions: [{ service: "Dynamic service", uncertain: true }] }]);
    expect(JSON.stringify(analysis)).not.toMatch(/dynamic_piano_action|never include this service data/);
    expect(() =>
      planButtonAssignment(
        r.inventory,
        {
          controlId: HK,
          gestureKey: double,
          action: { service: "light.toggle", entityId: LIGHTS[0], data: {} },
          enabled: true,
          allowExisting: false,
          fingerprint: buttonInventoryFingerprint(r.inventory),
          changesVersion: "fixture",
        },
        [],
      ),
    ).toThrow(/acknowledge coexistence/);
    expect(f.ha.write).not.toHaveBeenCalled();
    expect(f.rest.post).not.toHaveBeenCalled();
  });

  it("keeps unverified or malformed branches possible and never fabricates an unexposed press", async () => {
    const { f, read, config } = setup();
    for (const response of [new Error("not supported"), { substituted_config: { ...PROBE, conditions: [] } }]) {
      const r = await read(response);
      const press = key(r.homekit.gestures, 4, "double_press");
      expect(r.homekit.existing[press]).toMatchObject([{ id: "route", match: "possible", services: [], targets: [] }]);
      const { analysis } = await buildButtonAnalysis(r.homekit, r);
      expect(analysis.gestures.find(({ key }) => key === press)?.handlers[0]).toMatchObject({
        match: "possible",
        actions: [],
        notes: expect.arrayContaining([expect.stringContaining("could not be verified")]),
      });
    }
    f.addAutomation("route", { use_blueprint: { path: PATH, input: { ...config.use_blueprint.input, b1_single: "{{ malformed }}" } } });
    f.raw.states.find(({ entity_id }) => entity_id === `${PREFIX}_4`)!.attributes!.event_types = ["single_press"];
    const r = await read();
    expect(r.homekit.existing[key(r.homekit.gestures, 1, "single_press")]).toMatchObject([{ match: "possible", services: [] }]);
    expect(r.homekit.gestures.some((g) => g.eventEntity === `${PREFIX}_4` && g.eventType === "double_press")).toBe(false);
  });

  it.each([{ variables: { eid: "event.other" } }, { triggers: [{ trigger: "time", at: "12:00" }] }, { actions: [{ action: "light.turn_on" }] }])(
    "keeps the press opaque for stored routing or action overrides",
    async (override) => {
      const { f, read, config } = setup();
      f.addAutomation("route", { ...config, ...override });
      const r = await read();
      expect(r.aqaraH2RouterVerified).toBe(true);
      const press = key(r.homekit.gestures, 4, "double_press");
      expect(r.homekit.existing[press]).toMatchObject([{ match: "possible", services: [], targets: [] }]);
      const { analysis } = await buildButtonAnalysis(r.homekit, r);
      expect(analysis.gestures.find(({ key }) => key === press)?.handlers).toMatchObject([
        { match: "possible", actions: [], notes: expect.arrayContaining([expect.stringContaining("overrides")]) },
      ]);
    },
  );

  it("groups only unique registry-proven companion records and omits serials from the button inventory", async () => {
    const { f, read } = setup();
    const paired = await read();
    expect(paired.homekit.companionControl).toEqual({ id: LAN, name: "Aqara alias", areaId: null, integration: "aqara_lanlink" });
    expect(paired.inventory.controls.some(({ id }) => id === LAN)).toBe(false);
    expect(findButtonControl(paired.inventory.controls, LAN)).toBe(paired.homekit);
    expect(JSON.stringify(paired.inventory).toLowerCase()).not.toContain(SERIAL.toLowerCase());
    expect(paired.inventory.controls.find(({ id }) => id === "device:another_piano")?.companionControl).toBeUndefined();
    expect(paired.inventory.controls.find(({ id }) => id === "device:unrelated")?.companionControl).toBeUndefined();
    f.raw.devices.push({ id: "duplicate", serial_number: SERIAL.toUpperCase(), identifiers: [["homekit_controller:accessory-id", "duplicate-accessory"]] });
    const ambiguous = await read();
    expect(ambiguous.inventory.controls.find(({ id }) => id === LAN)?.gestures).toHaveLength(1);
    expect(ambiguous.homekit.companionControl).toBeUndefined();
  });

  it("keeps four numbered controls with their eight presses while retaining both LAN event and enum sources", async () => {
    const { f, read } = setup();
    f.triggers.lanlink_piano = [];
    for (const domain of ["event", "sensor"]) {
      for (const channel of [1, 2]) {
        const id = `${domain}.lan_piano_${channel}`;
        f.raw.entities.push({ entity_id: id, device_id: "lanlink_piano", platform: "aqara_lanlink", original_name: `Switch Button${channel}` });
        f.raw.states.push({
          entity_id: id,
          state: "single_press",
          attributes: {
            friendly_name: `LAN channel ${channel}`,
            ...(domain === "sensor"
              ? { device_class: "enum", options: ["single_press", "double_press"] }
              : { device_class: "button", event_types: ["single_press", "double_press"] }),
          },
        });
      }
    }
    f.addAutomation("lan_only", {
      alias: "LAN-only action",
      triggers: [{ trigger: "state", entity_id: "event.lan_piano_2", attribute: "event_type", to: "double_press" }],
      actions: [{ action: "light.turn_on", target: { entity_id: INPUT } }],
    });
    const readout = await read();
    const { homekit } = readout;
    const sensor = homekit.gestures.find(({ enumSensor }) => enumSensor === "sensor.lan_piano_1")!;
    const event = homekit.gestures.find(({ eventEntity, eventType }) => eventEntity === "event.lan_piano_2" && eventType === "double_press")!;
    const { primary, homeKitEvents, aqaraLan } = controlButtonMatrices(homekit, [{ gestureKey: sensor.key, id: "original LAN assignment" }]);
    expect(homekit.gestures).toHaveLength(24);
    expect(primary.buttons.map(({ label }) => label)).toEqual(["Button 1", "Button 2", "Button 3", "Button 4"]);
    expect(primary.counts.assigned + primary.counts.empty).toBe(8);
    expect(primary.buttons[3].presses.get("Double press")?.flatMap(({ external }) => external)).toEqual([]);
    const double = homeKitEvents.buttons[3].presses.get("Double press")!;
    expect(double[0].gesture.eventEntity).toBe(`${PREFIX}_4`);
    expect(double[0].external.flatMap(({ targets }) => targets)).toEqual(LIGHTS);
    expect(aqaraLan.buttons).toHaveLength(4);
    expect(aqaraLan.counts).toEqual({ assigned: 2, empty: 6 });
    const sources = aqaraLan.buttons.flatMap(({ presses }) => [...presses.values()].flat());
    expect(sources.map(({ gesture }) => gesture.sourceControlId)).toEqual(Array(8).fill(LAN));
    expect(sources.find(({ gesture }) => gesture.key === sensor.key)?.bindings).toEqual([{ gestureKey: sensor.key, id: "original LAN assignment" }]);
    expect(sources.find(({ gesture }) => gesture.key === event.key)?.external).toMatchObject([{ id: "lan_only", targets: [INPUT] }]);
  });

  it("keeps overlapping HomeKit sources independently assignable and requires coexistence review for uncertain matches", async () => {
    const { f, read } = setup();
    const r = await read();
    const native = r.homekit.gestures.find(({ trigger }) => trigger.type === "button1")!;
    const event = r.homekit.gestures.find(({ eventEntity }) => eventEntity === `${PREFIX}_1`)!;
    const lan = r.homekit.gestures.find(({ sourceControlId }) => sourceControlId === LAN)!;
    const action = { service: "light.toggle", entityId: LIGHTS[0], data: {} };
    const plan = (controlId: string, gestureKey: string, allowExisting = true, read = r) =>
      planButtonAssignment(
        read.inventory,
        { controlId, gestureKey, action, enabled: true, allowExisting, fingerprint: buttonInventoryFingerprint(read.inventory), changesVersion: "fixture" },
        [],
      );
    expect(() => plan(HK, native.key, false)).toThrow(/acknowledge coexistence/);
    const nativeBinding = (plan(HK, native.key).fields?.button_map as ButtonMap).bindings[0];
    const eventBinding = (plan(HK, event.key).fields?.button_map as ButtonMap).bindings[0];
    expect(nativeBinding.key).not.toBe(eventBinding.key);
    expect(nativeBinding.trigger).toEqual(native.trigger);
    expect(eventBinding.trigger).toEqual(event.trigger);
    expect(() => plan(HK, lan.key)).toThrow(/no longer exposed/);
    const saved = plan(LAN, lan.key);
    const map = saved.fields?.button_map as ButtonMap;
    const id = String(saved.fields?.automation_id);
    f.addAutomation(id, buttonConfig(id, String(saved.fields?.alias), map));
    const after = await read();
    const updated = plan(LAN, lan.key, true, after);
    expect((updated.fields?.button_map as ButtonMap).bindings).toEqual(map.bindings);
    expect(after.homekit.existing[lan.key]).toMatchObject([{ id, managed: true }]);
    const { analysis } = await buildButtonAnalysis(after.homekit, after);
    expect(analysis.gestures.find(({ key }) => key === lan.key)?.handlers).toMatchObject([{ id, managed: true, match: "exact" }]);
    const scoped = await discoverButtons(f.ha, f.rest, f.raw, f.hierarchy(), { only: new Set([LAN, HK]) });
    expect(scoped.inventory.controls.map(({ id }) => id).sort()).toEqual([HK, LAN]);
    expect(scoped.inventory.controls.find(({ id }) => id === LAN)?.gestures[0].key).toBe(lan.key);
  });

  it("retains ambiguous numbered HomeKit entities even when their labels coincide", async () => {
    const { f, read } = setup();
    const existing = f.raw.entities.find(({ entity_id }) => entity_id === `${PREFIX}_1`)!;
    const duplicate = "event.other_name_1";
    f.raw.entities.push({ ...existing, entity_id: duplicate });
    f.raw.states.push({
      entity_id: duplicate,
      state: "unknown",
      attributes: { friendly_name: "Renamed Piano input 1", device_class: "button", event_types: ["single_press"] },
    });
    const r = await read();
    const events = r.homekit.gestures.filter(({ eventEntity }) => eventEntity === existing.entity_id || eventEntity === duplicate);
    expect(events).toHaveLength(2);
    expect(events.every(({ physicalButton }) => physicalButton === undefined)).toBe(true);
    const { primary: matrix, homeKitEvents } = controlButtonMatrices(r.homekit, []);
    expect(homeKitEvents.buttons.filter(({ label }) => label.startsWith("Renamed Piano input 1"))).toHaveLength(2);
    expect(matrix.buttons.find(({ label }) => label === "Button 1")?.presses.get("Single press")).toHaveLength(1);
  });

  it("keeps a HomeKit service name separate from the reversed native service-label order", async () => {
    const { f, read } = setup();
    // HA names event entities from the service and numbers native triggers after
    // sorting on SERVICE_LABEL_INDEX. Both sources can expose the same press.
    const services = [
      { entityId: `${PREFIX}_1`, name: "Switch Button1", labelIndex: 2, iid: 10 },
      { entityId: `${PREFIX}_2`, name: "Switch Button2", labelIndex: 1, iid: 20 },
    ];
    for (const { entityId, name, iid } of services) {
      const row = f.raw.entities.find(({ entity_id }) => entity_id === entityId)!;
      row.original_name = name;
      row.unique_id = `fixture-accessory_1_${iid}_${iid + 1}`;
      f.raw.states.find(({ entity_id }) => entity_id === entityId)!.attributes!.friendly_name = name;
    }
    const ordered = [...services].sort((a, b) => a.labelIndex - b.labelIndex);
    expect(ordered[0].entityId).toBe(`${PREFIX}_2`);
    const native = ordered.map((_, index) => ({
      platform: "device",
      device_id: "homekit_piano",
      domain: "homekit_controller",
      type: `button${index + 1}`,
      subtype: "single_press",
    }));
    f.triggers.homekit_piano = [...native, ...f.triggers.homekit_piano.filter(({ type }) => type !== "button1" && type !== "button2")];
    f.addAutomation("native_first", { triggers: [native[0]], actions: [{ action: "light.turn_on", target: { entity_id: LIGHTS[0] } }] });

    const r = await read();
    const { primary, homeKitEvents } = controlButtonMatrices(r.homekit, []);
    const nativeFirst = primary.buttons[0].presses.get("Single press")!;
    const eventNamedFirst = homeKitEvents.buttons.find(({ label }) => label === services[0].name)!.presses.get("Single press")!;
    expect(nativeFirst.map(({ external }) => external.map(({ id }) => id))).toEqual([["native_first"]]);
    expect(eventNamedFirst.map(({ external }) => external.map(({ id }) => id))).toEqual([["route"]]);
    expect(eventNamedFirst[0].gesture.physicalButton).toBeUndefined();
    for (const gesture of [nativeFirst[0].gesture, eventNamedFirst[0].gesture]) {
      const handlers = existingForButtonCoexistence(r.homekit, gesture);
      expect(new Set(handlers.map(({ id }) => id))).toEqual(new Set(["native_first", "route"]));
    }
  });

  it("does not create asymmetric links through a merged record with distinct serial proofs", async () => {
    const { f, read } = setup();
    f.raw.devices.find(({ id }) => id === "homekit_piano")!.identifiers!.push(["aqara_lanlink", "lumi.1111222233334444"]);
    f.raw.devices.push({ id: "merged_sibling", serial_number: "1111222233334444", identifiers: [["homekit_controller:accessory-id", "merged-accessory"]] });
    const r = await read();
    const affected = r.inventory.controls.filter(({ id }) => [HK, LAN, "device:merged_sibling"].includes(id));
    expect(affected).toHaveLength(3);
    expect(affected.every(({ companionControl }) => companionControl === undefined)).toBe(true);
  });
});
