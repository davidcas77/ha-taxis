import { describe, expect, it } from "vitest";

import { addedState, applyDelta, changedState, trimAttributes } from "./live.ts";

describe("live states", () => {
  it("keeps only the listed attributes of a domain", () => {
    const all = { friendly_name: "x", brightness: 3, percentage: 4, entity_picture: "/api?token=s", access_token: "s", entity_id: ["light.a"], secret: 1 };
    expect(trimAttributes("light.a", all)).toEqual({ friendly_name: "x", brightness: 3 });
    expect(trimAttributes("fan.a", all)).toEqual({ friendly_name: "x", percentage: 4 });
    expect(trimAttributes("camera.a", all)).toEqual({ friendly_name: "x" });
    expect(trimAttributes("constructor.a", all)).toEqual({ friendly_name: "x" });
    expect(trimAttributes("person.a", all)).toEqual({});
  });

  it("merges a change into a state, keeping the last change time unless the state changed", () => {
    const first = addedState("light.a", { s: "on", a: { brightness: 10, color_mode: "hs" }, lc: 1000.5 });
    expect(first).toEqual({ s: "on", a: { brightness: 10, color_mode: "hs" }, c: 1_000_500 });
    const dimmed = changedState("light.a", first, { "+": { lu: 1001, a: { brightness: 20, access_token: "s" } }, "-": { a: ["color_mode"] } });
    expect(dimmed).toEqual({ s: "on", a: { brightness: 20 }, c: 1_000_500 });
    expect(changedState("light.a", dimmed, { "+": { s: "off", lc: 1002 } })).toMatchObject({ s: "off", c: 1_002_000 });
  });

  it("applies a delta", () => {
    const a = { s: "1", a: {}, c: 0 };
    expect(applyDelta({ "sensor.a": a, "sensor.b": a }, { set: { "sensor.c": a }, gone: ["sensor.b"] })).toEqual({ "sensor.a": a, "sensor.c": a });
  });
});
