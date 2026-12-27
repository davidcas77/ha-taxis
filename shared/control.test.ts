import { describe, expect, it } from "vitest";

import { controlCalls, intentsFor, needsConfirm, type ControlEntity, type ControlIntent, type ControlRequest } from "./control.ts";

const entity = (domain: string, attributes: Record<string, unknown> = {}, extra: Partial<ControlEntity> = {}): ControlEntity => ({
  domain,
  deviceClass: null,
  disabled: false,
  attributes,
  ...extra,
});

const lamp = (min: number, max: number) => entity("light", { supported_color_modes: ["color_temp"], min_color_temp_kelvin: min, max_color_temp_kelvin: max });
const HOME: Record<string, ControlEntity> = {
  "light.warm": lamp(2000, 4000),
  "light.wide": lamp(2000, 6500),
  "light.plain": entity("light", { supported_color_modes: ["onoff"] }),
  "light.off_limits": entity("light", {}, { disabled: true }),
  "switch.a": entity("switch"),
  "fan.a": entity("fan", { supported_features: 49 }),
  "fan.speedless": entity("fan", { supported_features: 0 }),
  "climate.a": entity("climate", { supported_features: 1, min_temp: 7, max_temp: 35, hvac_modes: ["off", "heat"] }),
  "climate.range": entity("climate", { supported_features: 2, hvac_modes: ["heat_cool"] }),
  "media_player.a": entity("media_player", { supported_features: 4 }),
  "automation.a": entity("automation"),
  "button.restart": entity("button"),
  "alarm_control_panel.a": entity("alarm_control_panel"),
};

const plan = (intent: ControlIntent, entityIds: string[], value?: ControlRequest["value"]) => controlCalls({ intent, entityIds, value }, HOME);
const calls = (...args: Parameters<typeof plan>) => {
  const made = plan(...args);
  if (!made.ok) throw new Error(made.error);
  return made.calls;
};

describe("controlCalls", () => {
  it("splits mixed domains into one call each, with the automation's stop_actions", () => {
    expect(calls("off", ["light.warm", "switch.a", "light.wide", "automation.a"])).toEqual([
      { domain: "light", service: "turn_off", entityIds: ["light.warm", "light.wide"] },
      { domain: "switch", service: "turn_off", entityIds: ["switch.a"] },
      { domain: "automation", service: "turn_off", entityIds: ["automation.a"], data: { stop_actions: true } },
    ]);
  });

  it("calls in hundreds", () => {
    const ids = Array.from({ length: 250 }, (_, i) => `switch.n${i}`);
    const made = controlCalls({ intent: "on", entityIds: ids }, Object.fromEntries(ids.map((id) => [id, entity("switch")])));
    expect(made.ok && made.calls.map((c) => c.entityIds.length)).toEqual([100, 100, 50]);
    expect(made.ok && made.calls.flatMap((c) => c.entityIds)).toEqual(ids);
  });

  it("sends a colour temperature only when one value suits every light", () => {
    expect(calls("kelvin", ["light.warm"], 9000)[0].data).toEqual({ color_temp_kelvin: 4000 });
    expect(calls("kelvin", ["light.warm", "light.wide"], 3000)[0].data).toEqual({ color_temp_kelvin: 3000 });
    expect(calls("kelvin", ["light.warm", "light.wide"], 1000)[0].data).toEqual({ color_temp_kelvin: 2000 });
    expect(plan("kelvin", ["light.warm", "light.wide"], 5000).ok).toBe(false);
  });

  it("converts the volume", () => {
    expect(calls("volume", ["media_player.a"], 40)).toEqual([
      { domain: "media_player", service: "volume_set", entityIds: ["media_player.a"], data: { volume_level: 0.4 } },
    ]);
  });

  it.each<[ControlIntent, string[], ControlRequest["value"]?]>([
    ["on", []],
    ["on", ["light.gone"]],
    ["on", ["light.off_limits"]],
    ["on", ["button.restart"]],
    ["press", ["button.restart"]],
    ["off", ["alarm_control_panel.a"]],
    ["brightness", ["light.plain"], 50],
    ["brightness", ["light.warm", "switch.a"], 50],
    ["brightness", ["light.warm"], 0],
    ["brightness", ["light.warm"], 101],
    ["brightness", ["light.warm"], 1.5],
    ["brightness", ["light.warm"], "50"],
    ["brightness", ["light.warm"]],
    ["kelvin", ["light.warm"], 999],
    ["percentage", ["fan.a"], 101],
    ["percentage", ["fan.speedless"], 50],
    ["on", ["fan.speedless"]],
    ["temperature", ["climate.a"], 36],
    ["temperature", ["climate.a"], Number.NaN],
    ["temperature", ["climate.range"], 20],
    ["mode", ["climate.a"], "cool"],
    ["mode", ["climate.a", "climate.range"], "heat"],
    ["volume", ["media_player.a"], -1],
    ["on", ["media_player.a"]],
    ["on", ["light.warm"], 1],
  ])("refuses %s for %j with %j", (intent, ids, value) => {
    expect(plan(intent, ids, value)).toMatchObject({ ok: false, error: expect.stringMatching(/\.$|\. /) });
  });
});

describe("intentsFor", () => {
  const of = (domain: string, supportedFeatures: number, attributes: Record<string, unknown> = {}) => intentsFor({ domain, supportedFeatures, attributes });

  it("offers only what the entity can do", () => {
    expect(of("light", 0, { supported_color_modes: ["onoff"] })).toEqual(["on", "off"]);
    expect(of("light", 0, { supported_color_modes: ["hs"] })).toEqual(["on", "off", "brightness"]);
    expect(of("light", 0, { supported_color_modes: ["color_temp"] })).toEqual(["on", "off", "brightness", "kelvin"]);
    expect(of("cover", 3)).toEqual(["open", "close"]);
    expect(of("cover", 15)).toEqual(["open", "close", "position", "stop"]);
    expect(of("valve", 1)).toEqual(["open"]);
    expect(of("vacuum", 8192 | 16)).toEqual(["start", "dock"]);
    expect(of("media_player", 1)).toEqual([]);
    expect(of("media_player", 1 | 16384 | 32)).toEqual(["play_pause", "next"]);
    expect(of("climate", 1, { hvac_modes: ["off"] })).toEqual(["temperature", "mode"]);
    expect(of("button", 0)).toEqual([]);
    expect(of("constructor", 0)).toEqual([]);
  });
});

describe("needsConfirm", () => {
  it("covers unlocking, valves, and opening a garage, gate or door", () => {
    const cover = (deviceClass: string | null) => ({ domain: "cover", deviceClass });
    expect(needsConfirm("unlock", { domain: "lock", deviceClass: null })).toBe(true);
    expect(needsConfirm("lock", { domain: "lock", deviceClass: null })).toBe(false);
    expect(needsConfirm("open", { domain: "valve", deviceClass: null })).toBe(true);
    for (const c of ["garage", "gate", "door"]) {
      expect(needsConfirm("open", cover(c))).toBe(true);
      expect(needsConfirm("position", cover(c), 1)).toBe(true);
      expect(needsConfirm("position", cover(c), 0)).toBe(false);
      expect(needsConfirm("close", cover(c))).toBe(false);
    }
    expect(needsConfirm("open", cover("blind"))).toBe(false);
  });
});
