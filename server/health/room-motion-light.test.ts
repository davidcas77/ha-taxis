import { describe, expect, it } from "vitest";
import { observeRoomMotionLight } from "./room-motion-light.ts";

const origin = Date.parse("2026-03-01T10:00:00Z");
const motion = "binary_sensor.demo_motion";
const light = "light.demo_lamp";
const stamp = (seconds: number) => new Date(origin + seconds * 1000).toISOString();
const live = (state: string | null = "off", changed: string | null = null) => ({
  motion: { entityId: motion, state, lastChanged: changed },
  light: { entityId: light, state, lastChanged: changed },
});

function row(entity_id: string, offset: number, state: string, changed = offset) {
  return { entity_id, state, last_changed: stamp(changed), last_updated: stamp(offset), attributes: { private: "excluded" } };
}

function fixture(motions: number[], lights: number[] = motions.map((m) => m + 2), widths: number[] = []) {
  const edges = (id: string, times: number[], fall: (index: number) => number) => [
    row(id, 0, "off"),
    ...times.flatMap((at, index) => [row(id, at, "on"), row(id, at + fall(index), "off")]).sort((a, b) => a.last_updated.localeCompare(b.last_updated)),
  ];
  return [edges(motion, motions, () => 0.5), edges(light, lights, (index) => widths[index] ?? 10)];
}

function observe(rows: unknown, seconds = 1000, states = live()) {
  return observeRoomMotionLight(rows, states, origin, origin + seconds * 1000);
}

describe("recorded motion and light evidence", () => {
  it("counts independent starts and detects regular paired runs and repeated completed on-times", () => {
    const data = fixture([100, 160, 220, 280, 340, 400], [102, 162, 222, 282, 342, 402, 490], [10, 10.1, 10.05, 9.95, 10, 10, 4]);
    const result = observe(data);
    expect(result).toMatchObject({
      kind: "observed",
      motion: { starts: 6, matched: 6, notFollowed: 0, uncertain: 0, clearMs: 997000 },
      light: { starts: 7, otherStarts: 1, uncertainStarts: 0, onMs: 64100 },
      coverage: { knownMs: 1000000, windowMs: 1000000, incompleteSignals: [] },
      cadence: { starts: 6, periodMs: 60000, maxErrorMs: 0, from: stamp(100), until: stamp(400) },
      duration: { runs: 6, durationMs: 10025, maxErrorMs: 75, from: stamp(402), until: stamp(412) },
    });
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("reports standalone raw motion rhythm separately from unrelated light starts", () => {
    expect(observe(fixture([155, 201, 247, 293, 339, 385], [75, 120, 213, 302, 470]))).toMatchObject({
      kind: "observed",
      motion: { starts: 6, matched: 0 },
      motionCadence: { starts: 6, periodMs: 46000 },
      light: { starts: 5, otherStarts: 5 },
      cadence: null,
      duration: null,
    });
  });

  it("finds a shared interval across jitter when the first few events alone give the wrong period", () => {
    const jitters = [0, -2, -4, -6, -8, -4, 0, 4, 8, 4, 0, -4, -8, -4, 0, 4, 8, 4, 0];
    const starts = jitters.map((jitter, i) => 100 + i * 6500 + jitter);
    expect(observe(fixture(starts), starts.at(-1)! + 20)).toMatchObject({
      cadence: { starts: 19, periodMs: 6500000, maxErrorMs: 8000, from: stamp(starts[0]), until: stamp(starts[18]) },
    });
    const drifting = [100, 6600, 13100, 19601, 26120, 32660, 39210, 45770];
    expect(observe(fixture(drifting), 46000)).toMatchObject({ cadence: null });
  });

  it("treats ties, competing rises and the unobserved follow window as uncertain", () => {
    const data = fixture([10, 20, 22, 40, 60, 80, 99], [10, 24, 42, 44, 65], [1, 1, 1, 1, 10]);
    expect(observe(data, 100)).toMatchObject({
      motion: { starts: 7, matched: 1, notFollowed: 1, uncertain: 5 },
      light: { starts: 5, otherStarts: 0, uncertainStarts: 4 },
      cadence: null,
      duration: null,
    });
  });

  it("does not bridge an unmatched raw rise or an unavailable interval", () => {
    const data = fixture([100, 160, 220, 250, 280, 340, 400], [102, 162, 222, 282, 342, 402]);
    const interrupted = fixture([100, 160, 220, 280, 340, 400]);
    interrupted[0].splice(7, 0, row(motion, 235, "unknown"), row(motion, 245, "off"));
    expect(observe(data)).toMatchObject({ motion: { starts: 7, matched: 6, notFollowed: 1 }, cadence: null, duration: { runs: 6 } });
    expect(observe(interrupted)).toMatchObject({
      coverage: { incompleteSignals: ["motion"], knownMs: 990000 },
      motionCadence: null,
      cadence: null,
      duration: { runs: 6 },
    });
  });

  it("marks delayed changes and live conflicts uncertain without erasing earlier valid matches", () => {
    const data = fixture([10, 30, 60, 100], [12, 32, 62, 102], [4, 4, 4, 4]);
    data[1].pop();
    data[1].splice(5, 0, row(light, 58, "off", 56));
    data[1].splice(8, 0, row(light, 88, "on", 84), row(light, 92, "off"));
    expect(observe(data, 105, live("off", stamp(102)))).toMatchObject({
      coverage: { incompleteSignals: ["motion", "light"] },
      motion: { matched: 2 },
      cadence: null,
      duration: null,
    });
  });

  it("keeps history when a current signal is unavailable and reports a light already on at the boundary", () => {
    const data = [[row(motion, 0, "off"), row(motion, 1, "on"), row(motion, 2, "off"), row(motion, 100, "on")], [row(light, 0, "on")]];
    expect(observe(data, 100, live("unavailable"))).toMatchObject({
      currentIssues: ["motion", "light"],
      motion: { starts: 1, matched: 0, notFollowed: 1 },
      light: { starts: 0, onMs: 100000 },
    });
  });

  it("does not count a baseline or exact-end edge as a rise, or a gap across never-overlapping history", () => {
    expect(observe([[row(motion, 0, "on"), row(motion, 55, "unknown")], [row(light, 55, "off")]])).toEqual({ kind: "no-history" });
    expect(observe([[row(motion, 0, "off")]])).toEqual({ kind: "no-history" });
    expect(observe([[], []])).toEqual({ kind: "no-history" });
    const data = fixture([10, 30, 50, 70, 90], [12, 32, 52, 72, 92], [8, 8, 8, 8, 8]);
    expect(observe(data, 100)).toMatchObject({ duration: null, motion: { starts: 5, matched: 5 } });
  });

  it("rejects foreign, contradictory, malformed or oversized history payloads", () => {
    expect(observe([[row("switch.demo_other", 0, "off")]])).toEqual({ kind: "history-unavailable" });
    expect(observe([[row(motion, 20, "on"), row(motion, 5, "off")]])).toEqual({ kind: "history-unavailable" });
    expect(observe([[{ entity_id: motion, state: "on", last_updated: "2026-02-31T00:00:00Z" }]])).toEqual({ kind: "history-unavailable" });
    expect(observe([Array.from({ length: 6001 }, () => row(motion, 0, "off"))])).toEqual({ kind: "history-limited" });
    expect(
      observe([
        [row(motion, 0, "off"), row(motion, 10, "off"), row(motion, 10, "on")],
        [row(light, 0, "off"), row(light, 12, "on")],
      ]),
    ).toMatchObject({
      coverage: { incompleteSignals: ["motion"] },
      motion: { starts: 0 },
      light: { starts: 1, uncertainStarts: 1 },
    });
  });
});
