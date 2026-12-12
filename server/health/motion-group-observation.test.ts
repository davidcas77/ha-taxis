import { describe, expect, it } from "vitest";
import coreFixture from "./fixtures/motion-history-core-2026.12.2.json";
import { observeMotionGroup } from "./motion-group-observation.ts";

const group = "binary_sensor.motion";
const a = "binary_sensor.entry";
const b = "binary_sensor.stairs";
const from = Date.parse("2026-12-12T10:00:00.000Z");
const end = from + 600_000;
type Change = [seconds: number, state: string];
const series = (id: string, ...changes: Change[]) =>
  changes.map(([after, state], index) => ({
    ...(index === 0 ? { entity_id: id, attributes: { private: "never return recorder attributes" } } : {}),
    state,
    last_changed: new Date(from + after * 1000).toISOString(),
  }));
const observe = (body: unknown, ids = [group, a, b], until = end) => observeMotionGroup(body, ids, from, until);

describe("motion group recorder observations", () => {
  it("uses the unmodified compact REST response from an isolated HA Core 2026.12.2 Recorder", () => {
    const ids = ["binary_sensor.fixture_group", "binary_sensor.fixture_entry", "binary_sensor.fixture_stairs"];
    const result = observeMotionGroup(coreFixture.body, ids, Date.parse(coreFixture.from), Date.parse(coreFixture.until));
    expect(result).toMatchObject({
      kind: "observed",
      members: [{ detections: 1 }, { detections: 1 }],
      group: { on: 1, off: 1 },
      examples: [{ kind: "overlap" }, { kind: "solo-followed" }],
    });
  });

  it("reports paired solo changes and overlapping inputs without claiming a second group trigger", () => {
    const result = observe([
      series(group, [0, "off"], [20.08, "on"], [115.08, "off"]),
      series(a, [0, "off"], [20, "on"], [110, "off"]),
      series(b, [0, "off"], [100, "on"], [115, "off"]),
    ]);
    expect(result).toEqual({
      kind: "observed",
      members: [
        { entityId: a, detections: 1, onAtStart: false },
        { entityId: b, detections: 1, onAtStart: false },
      ],
      group: { on: 1, off: 1, lastOn: "2026-12-12T10:00:20.080Z", lastOff: "2026-12-12T10:01:55.080Z" },
      examples: [
        { kind: "overlap", memberId: b, memberAt: "2026-12-12T10:01:40.000Z" },
        { kind: "solo-followed", memberId: a, memberAt: "2026-12-12T10:00:20.000Z", groupAt: "2026-12-12T10:00:20.080Z" },
      ],
    });
  });

  it("does not count the recorder's starting state as an observed detection", () => {
    expect(observe([series(group, [0, "on"]), series(a, [0, "on"]), series(b, [0, "off"])])).toMatchObject({
      kind: "observed",
      members: [{ detections: 0, onAtStart: true }, { detections: 0 }],
      examples: [],
    });
  });

  it("distinguishes a mixed input outcome, a missed change under either mode, and a short opportunity", () => {
    expect(observe([series(group, [0, "off"]), series(a, [0, "off"], [20, "on"]), series(b, [0, "off"], [30, "on"])])).toMatchObject({
      examples: [
        { kind: "review-on", memberId: b },
        { kind: "mixed-inputs", memberId: a },
      ],
    });
    expect(observe([series(group, [0, "on"]), series(a, [0, "on"], [20, "off"])], [group, a])).toMatchObject({
      examples: [{ kind: "review-off", memberId: a }],
    });
    expect(observe([series(group, [0, "off"]), series(a, [0, "off"], [20, "on"])], [group, a], from + 22_000)).toMatchObject({ examples: [] });
    expect(observe([series(group, [0, "off"]), series(a, [0, "off"], [20, "on"], [22, "off"])], [group, a])).toMatchObject({ examples: [] });
  });

  it("uses recorder ordering for events in the same integer millisecond", () => {
    const onset = (id: string, micro: number) => [...series(id, [0, "off"]), { state: "on", last_changed: `2026-12-12T10:00:20.000${micro}+00:00` }];
    expect(observe([onset(group, 123), onset(a, 122)], [group, a])).toMatchObject({ examples: [{ kind: "solo-followed" }] });
    expect(observe([onset(group, 122), onset(a, 123)], [group, a])).toMatchObject({ examples: [] });
  });

  it("separates retained evidence gaps from no history and malformed replies", () => {
    expect(observe([])).toEqual({ kind: "no-history" });
    expect(observe([series(group, [0, "off"]), series(a, [40, "unavailable"])])).toEqual({
      kind: "history-incomplete",
      issues: [
        { entityId: a, reason: "no-start-state" },
        { entityId: a, reason: "unavailable" },
        { entityId: b, reason: "no-history" },
      ],
    });
    expect(observe([series(group, [0, "off"]), series("binary_sensor.unrelated", [0, "on"])])).toEqual({ kind: "history-unavailable" });
    expect(observe([series(group, ...Array.from({ length: 2001 }, () => [0, "off"] as Change))])).toEqual({ kind: "history-limited" });
  });
});
