import { describe, expect, it } from "vitest";
import { observeRoomWalkthrough, type RoomWalkthroughSelection } from "./room-walkthrough.ts";

const from = Date.parse("2026-03-05T00:00:00.000Z");
const until = from + 600_000;
const at = (seconds: number) => new Date(from + seconds * 1000).toISOString();
const sensor = (kind: RoomWalkthroughSelection["kind"], entityId: string): RoomWalkthroughSelection => ({
  kind,
  entity: { entityId, deviceClass: kind === "contact" ? "window" : kind, state: null, unit: kind === "illuminance" ? "lx" : null, lastChanged: null },
});
const motion = sensor("motion", "binary_sensor.demo_motion");
const lux = sensor("illuminance", "sensor.demo_illuminance");
const contact = sensor("contact", "binary_sensor.demo_window");
const light = sensor("light", "light.demo_lamp");
function row(item: RoomWalkthroughSelection, seconds: number, state: string, attrs: Record<string, unknown> = {}) {
  return { entity_id: item.entity.entityId, last_updated: at(seconds), last_changed: at(seconds), state, attributes: attrs };
}
function inspect(body: unknown, selected: RoomWalkthroughSelection[]) {
  const result = observeRoomWalkthrough(body, selected, from, until);
  if (result.kind !== "observed") throw new Error(result.kind);
  return result.channels;
}

describe("room walk-through Recorder evidence", () => {
  it("counts exact changes strictly inside the window and returns the latest three in selection order", () => {
    const precise = "2026-03-05T00:00:20.010037Z";
    const changes = [-60, 0, 10, 20, 30, 40, 600].map((time, index) => row(motion, time, index % 2 ? "off" : "on"));
    changes[3].last_updated = changes[3].last_changed = precise;
    const result = inspect([changes, [row(contact, -10, "off"), row(contact, 130, "on")]], [contact, motion]);
    expect(result[0]).toMatchObject({
      kind: "contact",
      entityId: contact.entity.entityId,
      status: "changed",
      knownMs: 600_000,
      hasGaps: false,
      totalChanges: 1,
      changes: [{ at: at(130), from: "off", to: "on" }],
    });
    expect(result[1]).toMatchObject({
      kind: "motion",
      status: "changed",
      knownMs: 600_000,
      hasGaps: false,
      currentUnavailable: true,
      totalChanges: 4,
      changes: [
        { at: at(40), from: "on", to: "off" },
        { at: at(30), from: "off", to: "on" },
        { at: precise, from: "on", to: "off" },
      ],
    });
  });

  it("uses only validated lx values and keeps unavailable, restored and unrecorded periods apart from changes", () => {
    const result = inspect(
      [
        [
          row(lux, 0, "72", { unit_of_measurement: "lx", private: "excluded" }),
          row(lux, 10, "84", { unit_of_measurement: "W" }),
          row(lux, 20, "-10", { unit_of_measurement: "lx" }),
          row(lux, 30, "Infinity", { unit_of_measurement: "lx" }),
          row(lux, 40, "60", { unit_of_measurement: "lx", restored: true }),
          row(lux, 60, "36", { unit_of_measurement: "lx" }),
          row(lux, 70, "36.00", { unit_of_measurement: "lx" }),
          row(lux, 85, "44.25", { unit_of_measurement: "lx" }),
        ],
        [row(light, 0, "off"), row(light, 100, "unavailable"), row(light, 120, "on", { restored: true }), row(light, 150, "off")],
      ],
      [lux, light, contact],
    );
    expect(result[0]).toMatchObject({ status: "changed", hasGaps: true, knownMs: 550_000, totalChanges: 1, changes: [{ at: at(85), from: 36, to: 44.25 }] });
    expect(result[1]).toMatchObject({ status: "no-change", hasGaps: true, knownMs: 550_000, totalChanges: 0, changes: [] });
    expect(result[2]).toMatchObject({ status: "no-reliable-history", hasGaps: true, knownMs: 0, changes: [] });
    expect(JSON.stringify(result)).not.toMatch(/attributes|excluded|entity_id|Infinity/);
  });

  it("does not promote first available rows, simultaneous conflicts, or delayed changes to detections", () => {
    const logs = [
      row(motion, 10, "on"),
      row(motion, 20, "off"),
      row(motion, 30, "on"),
      row(motion, 30, "off"),
      row(motion, 40, "on"),
      { ...row(motion, 80, "off"), last_changed: at(60) },
      row(motion, 90, "on"),
      row(motion, 99, "on"),
      row(motion, 100, "off"),
    ];
    const [result] = inspect([[...logs, row(motion, 110, "on", { device_class: "door" })]], [motion]);
    expect(result).toMatchObject({
      hasGaps: true,
      totalChanges: 3,
      changes: [
        { at: at(100), from: "on", to: "off" },
        { at: at(90), from: "off", to: "on" },
        { at: at(20), from: "on", to: "off" },
      ],
    });
    expect(result.knownMs).toBeCloseTo(61_000, 1);
  });

  it("uses a newer current reading only to identify a possible Recorder gap", () => {
    const liveLight = { ...light, entity: { ...light.entity, state: "on", lastChanged: at(100) } };
    const [result] = inspect([[row(light, 0, "off"), row(light, 40, "on"), row(light, 50, "off")]], [liveLight]);
    expect(result).toMatchObject({
      status: "changed",
      hasGaps: true,
      knownMs: 100_000,
      currentUnavailable: false,
      changes: [
        { at: at(50), from: "on", to: "off" },
        { at: at(40), from: "off", to: "on" },
      ],
    });
    const [tie] = inspect([[row(light, 0, "off"), row(light, 100, "off")]], [liveLight]);
    expect(tie).toMatchObject({ status: "no-change", hasGaps: true, changes: [] });
    const [same] = inspect([[row(light, 0, "on"), row(light, 40, "off"), row(light, 50, "on")]], [liveLight]);
    expect(same.knownMs).toBeCloseTo(50_000, 1);
    expect(same.totalChanges).toBe(2);
  });

  it("accounts for live conflicts at and between the last state change and attribute-update timestamps", () => {
    const changes = [row(light, 0, "off"), row(light, 3, "on"), row(light, 6, "off")];
    const delayed = [...changes, { ...row(light, 20, "on"), last_changed: at(10) }];
    const withLive = (logs: typeof changes, state: "on" | "off", changed: number) =>
      inspect([logs], [{ ...light, entity: { ...light.entity, state, lastChanged: at(changed) } }])[0];
    const earlier = [
      { at: at(6), from: "on", to: "off" },
      { at: at(3), from: "off", to: "on" },
    ];
    expect(withLive(delayed, "off", 10)).toMatchObject({ hasGaps: true, knownMs: 10_000, changes: earlier });
    expect(withLive(delayed, "on", 15)).toMatchObject({ hasGaps: true, knownMs: 10_000, changes: earlier });
    expect(withLive(delayed, "off", 20)).toMatchObject({ hasGaps: true, knownMs: 6_000.001, changes: earlier });
    expect(withLive(delayed, "off", 5)).toMatchObject({ hasGaps: true, knownMs: 590_000, changes: earlier });

    const attributeOnly = [row(light, 0, "off"), row(light, 3, "on"), { ...row(light, 20, "on"), last_changed: at(3) }];
    expect(withLive(attributeOnly, "off", 10)).toMatchObject({
      hasGaps: true,
      knownMs: 10_000,
      changes: [{ at: at(3), from: "off", to: "on" }],
    });
    expect(withLive(attributeOnly, "off", 3)).toMatchObject({ hasGaps: true, knownMs: 3_000, totalChanges: 0, changes: [] });
  });

  it("rejects foreign, duplicate, malformed and oversized replies without partial output", () => {
    const initial = row(motion, 0, "off");
    for (const body of [
      null,
      [[row(light, 0, "on")]],
      [[initial, row(light, 20, "off")]],
      [[initial], [initial]],
      [[row(motion, 30, "off"), initial]],
      [[row(motion, 601, "off")]],
      [[{ ...initial, last_updated: "2026-02-30T00:00:00.000Z" }]],
    ])
      expect(observeRoomWalkthrough(body, [motion], from, until)).toEqual({ kind: "history-unavailable" });
    expect(observeRoomWalkthrough([Array(1501).fill(initial)], [motion], from, until)).toEqual({ kind: "history-limited" });
  });
});
