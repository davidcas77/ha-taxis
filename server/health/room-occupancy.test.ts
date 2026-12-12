import { describe, expect, it } from "vitest";
import { observeRoomOccupancy } from "./room-occupancy.ts";

const start = Date.parse("2026-03-05T23:00:00.000Z");
const minute = 60_000;
const end = start + 60 * minute;
const stamp = (offset: number) => new Date(start + offset * minute).toISOString();
const names = { occupancy: "binary_sensor.test_occupied", motion: "binary_sensor.test_motion", third: "binary_sensor.test_presence" } as const;
type Key = keyof typeof names;
const signal = (key: Key, state: "on" | "off", changed: string | null = null) => ({
  key,
  entity: { entityId: names[key], domain: "binary_sensor", state, lastChanged: changed },
});
const history = (key: Key, states: [number, string][]) =>
  states.map(([when, state], index) => ({
    ...(index === 0 ? { entity_id: names[key], attributes: { synthetic: "private" } } : {}),
    state,
    last_changed: stamp(when),
  }));

describe("occupancy history intervals", () => {
  it("calculates known overlap, partitions clear periods by the optional state, and keeps the longest span across midnight", () => {
    const records = [
      history("third", [
        [0, "on"],
        [15, "off"],
        [45, "unavailable"],
      ]),
      history("motion", [
        [0, "on"],
        [5, "off"],
        [20, "on"],
        [30, "off"],
      ]),
      history("occupancy", [
        [0, "on"],
        [50, "off"],
      ]),
    ];
    expect(observeRoomOccupancy(records, [signal("occupancy", "off"), signal("motion", "off"), signal("third", "off")], start, end)).toEqual({
      kind: "observed",
      pairKnownMs: 60 * minute,
      occupiedMs: 50 * minute,
      motionOnMs: 15 * minute,
      motionClearMs: 35 * minute,
      longestClear: { from: stamp(30), until: stamp(50), durationMs: 20 * minute },
      third: { kind: "binary", onMs: 10 * minute, offMs: 20 * minute, unknownMs: 5 * minute, occupancyOffWhileOnMs: 0, jointKnownMs: 45 * minute },
      issues: [{ signal: "third", reason: "unavailable" }],
    });
  });

  it("starts from unknown when the start is missing and does not bridge an unknown motion interval", () => {
    const records = [
      history("occupancy", [[0, "on"]]),
      history("motion", [
        [10, "off"],
        [20, "unknown"],
        [40, "off"],
      ]),
    ];
    const result = observeRoomOccupancy(records, [signal("occupancy", "on"), signal("motion", "off"), signal("third", "off")], start, end);
    expect(result).toEqual({
      kind: "observed",
      pairKnownMs: 30 * minute,
      occupiedMs: 60 * minute,
      motionOnMs: 0,
      motionClearMs: 30 * minute,
      longestClear: { from: stamp(40), until: stamp(60), durationMs: 20 * minute },
      third: { kind: "binary", onMs: 0, offMs: 0, unknownMs: 30 * minute, occupancyOffWhileOnMs: 0, jointKnownMs: 0 },
      issues: expect.arrayContaining([
        { signal: "third", reason: "no-history" },
        { signal: "motion", reason: "no-start-state" },
        { signal: "motion", reason: "unknown-state" },
      ]),
    });
  });

  it("counts occupancy off with the binary signal on across motion changes or missing motion, excluding unknown occupancy and third states", () => {
    const records = [
      history("occupancy", [
        [0, "off"],
        [20, "unknown"],
        [30, "off"],
        [50, "on"],
      ]),
      history("third", [
        [0, "on"],
        [35, "unavailable"],
        [45, "on"],
      ]),
    ];
    const signals = [signal("occupancy", "on"), signal("motion", "off"), signal("third", "on")];
    const third = { kind: "binary", occupancyOffWhileOnMs: 30 * minute, jointKnownMs: 40 * minute };
    expect(observeRoomOccupancy(records, signals, start, end)).toMatchObject({ pairKnownMs: 0, third });
    const motion = history("motion", [
      [0, "on"],
      [10, "off"],
      [40, "unknown"],
      [50, "off"],
    ]);
    expect(observeRoomOccupancy([...records, motion], signals, start, end)).toMatchObject({ pairKnownMs: 40 * minute, third });
  });

  it("counts a selected hold timer's active, idle, paused and unavailable time separately", () => {
    const timerId = "timer.fixture_hold";
    const records = [
      history("occupancy", [[0, "on"]]),
      history("motion", [[0, "off"]]),
      [
        { entity_id: timerId, state: "active", last_changed: stamp(0) },
        { state: "paused", last_changed: stamp(10) },
        { state: "idle", last_changed: stamp(20) },
        { state: "unavailable", last_changed: stamp(40) },
        { state: "active", last_changed: stamp(50) },
      ],
    ];
    const signals = [
      signal("occupancy", "on"),
      signal("motion", "off"),
      { key: "third" as const, entity: { entityId: timerId, domain: "timer", state: "active", lastChanged: stamp(50) } },
    ];
    expect(observeRoomOccupancy(records, signals, start, end)).toMatchObject({
      motionClearMs: 60 * minute,
      third: { kind: "timer", activeMs: 20 * minute, idleMs: 20 * minute, pausedMs: 10 * minute, unknownMs: 10 * minute },
      issues: [{ signal: "third", reason: "unavailable" }],
    });
  });

  it("handles simultaneous cross-signal edges and makes an unresolved equal-timestamp conflict unknown", () => {
    const records = [
      history("occupancy", [
        [0, "on"],
        [20, "off"],
        [30, "on"],
      ]),
      history("motion", [
        [0, "off"],
        [20, "on"],
        [30, "on"],
        [30, "off"],
        [50, "off"],
      ]),
    ];
    expect(observeRoomOccupancy(records, [signal("occupancy", "on"), signal("motion", "off")], start, end)).toMatchObject({
      kind: "observed",
      pairKnownMs: 40 * minute,
      motionOnMs: 0,
      motionClearMs: 30 * minute,
      longestClear: { from: stamp(0), until: stamp(20), durationMs: 20 * minute },
      issues: [{ signal: "motion", reason: "ambiguous" }],
    });
  });

  it("preserves microsecond order and treats an end-boundary edge as zero duration", () => {
    const records = [
      history("occupancy", [
        [0, "on"],
        [60, "off"],
      ]),
      [
        ...history("motion", [[0, "on"]]),
        { state: "off", last_changed: "2026-03-05T23:05:00.123455+00:00" },
        { state: "on", last_changed: "2026-03-05T23:05:00.123456+00:00" },
      ],
    ];
    expect(observeRoomOccupancy(records, [signal("occupancy", "off"), signal("motion", "on")], start, end)).toMatchObject({
      occupiedMs: 60 * minute,
      motionClearMs: 0.001,
      issues: [],
    });
  });

  it("withholds the recorder tail when an in-window live change is missing and ignores later live states", () => {
    const records = [
      history("occupancy", [[0, "on"]]),
      history("motion", [
        [0, "on"],
        [20, "off"],
      ]),
    ];
    for (const live of [signal("motion", "on", stamp(55)), signal("motion", "off", stamp(55))]) {
      expect(observeRoomOccupancy(records, [signal("occupancy", "on"), live], start, end)).toMatchObject({
        motionClearMs: 0,
        pairKnownMs: 20 * minute,
        issues: [{ signal: "motion", reason: "recorder-gap" }],
      });
    }
    expect(observeRoomOccupancy(records, [signal("occupancy", "on"), signal("motion", "on", stamp(61))], start, end)).toMatchObject({
      motionClearMs: 40 * minute,
      issues: [],
    });
  });

  it("rejects foreign, duplicate, malformed and oversized series without projecting arbitrary recorder data", () => {
    const selection = [signal("occupancy", "off"), signal("motion", "off")];
    const read = (body: unknown) => observeRoomOccupancy(body, selection, start, end);
    expect(read([])).toEqual({ kind: "no-history" });
    for (const body of [
      [history("third", [[0, "on"]])],
      [history("motion", [[0, "on"]]), history("motion", [[0, "off"]])],
      [
        history("motion", [
          [30, "off"],
          [10, "on"],
        ]),
      ],
      [history("motion", [[61, "off"]])],
      [[{ entity_id: names.motion, state: "on", last_changed: "2026-02-31T12:00:00Z" }]],
    ])
      expect(read(body)).toEqual({ kind: "history-unavailable" });
    expect(read([Array.from({ length: 6001 }, () => ({}))])).toEqual({ kind: "history-limited" });
    const unsafe = [history("motion", [[0, "raw_confidential_data"]]), history("occupancy", [[0, "off"]])];
    expect(JSON.stringify(read(unsafe))).not.toContain("raw_confidential_data");
  });
});
