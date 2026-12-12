import { describe, expect, it } from "vitest";
import { observeRoomOccupancy } from "./room-occupancy.ts";

const start = Date.parse("2026-03-05T23:00:00.000Z");
const minute = 60_000;
const end = start + 60 * minute;
const stamp = (offset: number) => new Date(start + offset * minute).toISOString();
const names = {
  occupancy: "binary_sensor.test_occupied",
  motion: "binary_sensor.test_motion",
  third: "binary_sensor.test_presence",
  timer: "timer.test_hold",
} as const;
type Key = keyof typeof names;
const signal = (key: Key, state: string, changed: string | null = null) => ({
  key,
  entity: { entityId: names[key], domain: key === "timer" ? "timer" : "binary_sensor", state, lastChanged: changed },
});
const history = (key: Key, states: [number, string][]) =>
  states.map(([when, state], index) => ({
    ...(index === 0 ? { entity_id: names[key], attributes: { synthetic: "private" } } : {}),
    state,
    last_changed: stamp(when),
  }));
const emptyPattern = { totalMs: 0, longest: null, sustainedCount: 0, sustainedMs: 0 };
const emptyTransitions = { binary: 0, occupancy: 0, matched: 0, tied: 0 };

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
      patterns: {
        occupiedClearIdle: null,
        occupiedClearIdleBinary: null,
        occupancyOffBinaryOn: emptyPattern,
        occupiedClearBinaryOn: {
          totalMs: 10 * minute,
          longest: { from: stamp(5), until: stamp(15), durationMs: 10 * minute },
          sustainedCount: 1,
          sustainedMs: 10 * minute,
        },
        binaryToOccupancy: { jointKnownMs: 45 * minute, on: emptyTransitions, off: { ...emptyTransitions, binary: 1 } },
        timerKnownMs: null,
        allKnownMs: null,
      },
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
      patterns: {
        occupiedClearIdle: null,
        occupiedClearIdleBinary: null,
        occupancyOffBinaryOn: emptyPattern,
        occupiedClearBinaryOn: emptyPattern,
        binaryToOccupancy: { jointKnownMs: 0, on: emptyTransitions, off: emptyTransitions },
        timerKnownMs: null,
        allKnownMs: null,
      },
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

  it("partitions clear occupied idle time by known binary states, without bridging unavailable signals", () => {
    const records = [
      history("occupancy", [
        [0, "on"],
        [40, "off"],
        [50, "unknown"],
        [55, "off"],
      ]),
      history("motion", [
        [0, "on"],
        [5, "off"],
        [35, "on"],
        [45, "unknown"],
        [55, "off"],
      ]),
      history("third", [
        [0, "off"],
        [10, "on"],
        [20, "unavailable"],
        [25, "on"],
        [57, "off"],
      ]),
      history("timer", [
        [0, "idle"],
        [15, "active"],
        [18, "idle"],
        [30, "paused"],
        [32, "idle"],
        [38, "unavailable"],
      ]),
    ];
    const signals = [signal("occupancy", "off"), signal("motion", "off"), signal("third", "off"), signal("timer", "unavailable")];
    expect(observeRoomOccupancy(records, signals, start, end)).toMatchObject({
      timer: { kind: "timer", activeMs: 3 * minute, idleMs: 25 * minute, pausedMs: 2 * minute, unknownMs: 0 },
      patterns: {
        occupiedClearIdle: {
          totalMs: 25 * minute,
          sustainedCount: 2,
          sustainedMs: 22 * minute,
          longest: { from: stamp(18), until: stamp(30), durationMs: 12 * minute },
        },
        occupiedClearIdleBinary: {
          off: { totalMs: 5 * minute, sustainedCount: 0, longest: { durationMs: 5 * minute } },
          on: { totalMs: 15 * minute, sustainedCount: 0 },
          unknown: { totalMs: 5 * minute, sustainedCount: 0 },
        },
        occupancyOffBinaryOn: {
          totalMs: 12 * minute,
          sustainedCount: 1,
          sustainedMs: 10 * minute,
          longest: { from: stamp(40), until: stamp(50), durationMs: 10 * minute },
        },
        occupiedClearBinaryOn: { totalMs: 20 * minute, sustainedCount: 2, sustainedMs: 20 * minute },
        binaryToOccupancy: { jointKnownMs: 50 * minute },
        timerKnownMs: 38 * minute,
        allKnownMs: 33 * minute,
      },
    });
  });

  it("counts only clipped intervals strictly longer than five minutes and retains microsecond boundaries", () => {
    const records = [
      history("occupancy", [[-20, "on"]]),
      history("motion", [[-20, "off"]]),
      [
        ...history("third", [
          [-20, "on"],
          [5, "off"],
          [10, "on"],
        ]),
        { state: "off", last_changed: "2026-03-05T23:15:00.000001Z" },
      ],
    ];
    const signals = [signal("occupancy", "on"), signal("motion", "off"), signal("third", "off")];
    expect(observeRoomOccupancy(records, signals, start, end)).toMatchObject({
      patterns: {
        occupiedClearBinaryOn: {
          totalMs: 600_000.001,
          sustainedCount: 1,
          sustainedMs: 300_000.001,
          longest: { from: stamp(10), until: "2026-03-05T23:15:00.000001Z", durationMs: 300_000.001 },
        },
      },
    });
  });

  it("splits a long overlap around an outage and uses the later Recorder baseline without counting excluded time or edges", () => {
    const records = [
      history("occupancy", [[0, "on"]]),
      history("motion", [
        [0, "off"],
        [12, "unavailable"],
        [38, "off"],
      ]),
      history("third", [
        [0, "off"],
        [39, "on"],
      ]),
      history("timer", [
        [0, "idle"],
        [11, "active"],
        [40, "idle"],
      ]),
    ];
    const signals = [signal("occupancy", "on"), signal("motion", "off"), signal("third", "on"), signal("timer", "idle")];
    const longest = { from: stamp(40), until: stamp(60), durationMs: 20 * minute };
    const total = 30 * minute;
    expect(observeRoomOccupancy(records, signals, start, end, { fromMs: start + 10 * minute, untilMs: start + 40 * minute })).toEqual({
      kind: "observed",
      pairKnownMs: total,
      occupiedMs: total,
      motionOnMs: 0,
      motionClearMs: total,
      longestClear: longest,
      third: { kind: "binary", onMs: 20 * minute, offMs: 10 * minute, unknownMs: 0, occupancyOffWhileOnMs: 0, jointKnownMs: total },
      timer: { kind: "timer", activeMs: 0, idleMs: total, pausedMs: 0, unknownMs: 0 },
      patterns: {
        occupiedClearIdle: { totalMs: total, longest, sustainedCount: 2, sustainedMs: total },
        occupiedClearIdleBinary: {
          on: { totalMs: 20 * minute, longest, sustainedCount: 1, sustainedMs: 20 * minute },
          off: { totalMs: 10 * minute, longest: { from: stamp(0), until: stamp(10), durationMs: 10 * minute }, sustainedCount: 1, sustainedMs: 10 * minute },
          unknown: emptyPattern,
        },
        occupancyOffBinaryOn: emptyPattern,
        occupiedClearBinaryOn: { totalMs: 20 * minute, longest, sustainedCount: 1, sustainedMs: 20 * minute },
        binaryToOccupancy: { jointKnownMs: total, on: emptyTransitions, off: emptyTransitions },
        timerKnownMs: total,
        allKnownMs: total,
      },
      issues: [],
    });
    expect(observeRoomOccupancy(records, signals, start, end, { fromMs: start + 5 * minute, untilMs: start + 55 * minute })).toMatchObject({
      patterns: { occupiedClearIdle: { totalMs: 10 * minute, longest: { durationMs: 5 * minute }, sustainedCount: 0, sustainedMs: 0 } },
    });
  });

  it("does not match edges across a short outage and keeps unrelated unverified tail states", () => {
    const seconds = (value: number) => value / 60;
    const records = [
      history("occupancy", [
        [0, "off"],
        [seconds(11.25), "on"],
        [seconds(14), "off"],
        [seconds(18.5), "on"],
      ]),
      history("motion", [
        [0, "off"],
        [seconds(10.5), "on"],
        [seconds(11), "off"],
        [50, "on"],
      ]),
      history("third", [
        [0, "off"],
        [seconds(10), "on"],
        [seconds(14), "off"],
        [seconds(18), "on"],
      ]),
    ];
    const signals = [signal("occupancy", "on"), signal("motion", "off", stamp(55)), signal("third", "on")];
    expect(observeRoomOccupancy(records, signals, start, end, { fromMs: start + 10_500, untilMs: start + 11_000 })).toMatchObject({
      pairKnownMs: 50 * minute - 500,
      motionOnMs: 0,
      patterns: {
        binaryToOccupancy: {
          on: { binary: 2, occupancy: 2, matched: 1, tied: 0 },
          off: { binary: 1, occupancy: 1, matched: 1, tied: 1 },
        },
      },
      issues: [{ signal: "motion", reason: "recorder-gap" }],
    });
  });

  it("matches same-direction edges one-to-one through two seconds, counts ties, and excludes longer, reversed and superseded edges", () => {
    const at = (seconds: number) => seconds / 60;
    const binary = history("third", [
      [0, "off"],
      [at(10), "on"],
      [at(20), "off"],
      [at(30), "on"],
      [at(40), "off"],
      [at(41), "on"],
      [at(50), "off"],
    ]);
    const occupancy = [
      ...history("occupancy", [
        [0, "off"],
        [at(12), "on"],
        [at(20), "off"],
      ]),
      { state: "on", last_changed: "2026-03-05T23:00:32.000001Z" },
      { state: "off", last_changed: "2026-03-05T23:00:42.000Z" },
      { state: "on", last_changed: "2026-03-05T23:00:43.000Z" },
      { state: "off", last_changed: "2026-03-05T23:00:49.000Z" },
    ];
    const signals = [signal("occupancy", "off"), signal("motion", "off"), signal("third", "off")];
    expect(observeRoomOccupancy([binary, occupancy], signals, start, end)).toMatchObject({
      patterns: {
        binaryToOccupancy: {
          jointKnownMs: 60 * minute,
          on: { binary: 3, occupancy: 3, matched: 1, tied: 0 },
          off: { binary: 3, occupancy: 3, matched: 1, tied: 1 },
        },
      },
    });
  });

  it("does not count start states, boundary changes, or edges on either side of an unknown state as matches", () => {
    const binary = history("third", [
      [0, "on"],
      [1, "off"],
      [2, "on"],
      [3, "off"],
      [60, "on"],
    ]);
    const occupancy = [
      ...history("occupancy", [[0, "on"]]),
      { state: "unknown", last_changed: "2026-03-05T23:01:00.500Z" },
      { state: "off", last_changed: "2026-03-05T23:01:01.000Z" },
      { state: "on", last_changed: "2026-03-05T23:02:00.500Z" },
      { state: "off", last_changed: "2026-03-05T23:03:00.500Z" },
      { state: "on", last_changed: stamp(60) },
    ];
    const signals = [signal("occupancy", "on"), signal("motion", "off"), signal("third", "on")];
    expect(observeRoomOccupancy([binary, occupancy], signals, start, end)).toMatchObject({
      patterns: {
        binaryToOccupancy: {
          jointKnownMs: 60 * minute - 500,
          on: { binary: 1, occupancy: 1, matched: 1, tied: 0 },
          off: { binary: 2, occupancy: 1, matched: 1, tied: 0 },
        },
      },
    });
    expect(observeRoomOccupancy([history("third", [[0, "on"]]), history("occupancy", [[0.01, "on"]])], signals, start, end)).toMatchObject({
      patterns: { binaryToOccupancy: { on: emptyTransitions, off: emptyTransitions } },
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
