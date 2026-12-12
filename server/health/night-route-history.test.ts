import { describe, expect, it } from "vitest";
import type { NightRouteHistoryRequest, NightRouteHistorySignal } from "../../shared/night-route-history.ts";
import { observeNightRoute } from "./night-route-history.ts";

const from = Date.parse("2026-04-04T20:00:00Z");
const until = from + 24 * 3_600_000;
const now = until + 5_000;
const ids: Record<NightRouteHistorySignal, string> = {
  contact: "binary_sensor.demo_contact",
  motion: "binary_sensor.demo_motion",
  illuminance: "sensor.demo_lux",
  strip: "light.demo_strip",
  main: "switch.demo_main",
  pause: "input_boolean.demo_pause",
  sun: "sun.sun",
};
const defaults = { contact: "off", motion: "off", illuminance: "8", strip: "off", main: "off", pause: "off", sun: "below_horizon" };
const policy = { windowSeconds: 20, luxThreshold: 20, contactInverted: false } as const;

type Sample = [seconds: number, state: string, lastChanged?: number, unit?: string];
type Fixture = Partial<Record<NightRouteHistorySignal, Sample[]>>;
const stamp = (seconds: number) => {
  const ms = from + Math.floor(seconds * 1000);
  return new Date(ms).toISOString().slice(0, -1) + String(Math.round(seconds * 1_000_000) % 1000).padStart(3, "0") + "Z";
};
const row = (key: NightRouteHistorySignal, [seconds, state, lastChanged = seconds, unit = "lx"]: Sample) => ({
  entity_id: ids[key],
  state,
  last_changed: stamp(lastChanged),
  last_updated: stamp(seconds),
  attributes: { private: "local fixture data", ...(key === "illuminance" ? { unit_of_measurement: unit, device_class: "illuminance" } : {}) },
});
function fixture(input: Fixture = {}) {
  const live = Object.fromEntries(
    (Object.keys(ids) as NightRouteHistorySignal[]).map((key) => [
      key,
      {
        entityId: ids[key],
        state: defaults[key],
        unit: key === "illuminance" ? "lx" : null,
        lastChanged: new Date(now).toISOString(),
        lastReported: new Date(now).toISOString(),
      },
    ]),
  ) as Parameters<typeof observeNightRoute>[1];
  const body = (Object.keys(ids) as NightRouteHistorySignal[]).map((key) => (input[key] ?? [[0, defaults[key]]]).map((sample) => row(key, sample)));
  const run = (settings: Partial<NightRouteHistoryRequest> = {}) => observeNightRoute(body, live, { ...policy, ...settings }, from, until, now);
  return { body, live, run };
}

describe("recorded night-route entries", () => {
  it("compares the two branches without crediting retries, changes after motion or actual strip activity to the draft", () => {
    const { run } = fixture({
      contact: [
        [0, "off"],
        [10, "on"],
        [45, "off"],
      ],
      motion: [
        [0, "off"],
        [11, "on"],
        [14, "off"],
        [18, "on"],
        [21, "off"],
        [36, "on"],
        [40, "off"],
        [46, "on"],
      ],
      illuminance: [
        [0, "8"],
        [1, "8", 0],
      ],
      strip: [
        [0, "off"],
        [12, "on"],
        [15, "off"],
        [46, "on"],
      ],
    });
    const evidence = run();
    expect(evidence).toMatchObject({
      kind: "observed",
      motionEntries: 4,
      uncertainMotionChanges: 0,
      entry: { recent: 1, consumed: 1, alreadyOpen: 1, closed: 1, uncertain: 0 },
      horizon: { night: 4, day: 0, unknown: 0 },
      checks: { pauseOn: 0, mainOn: 0, stripOn: 0, luxBelow: 4, luxAtOrAbove: 0, luxUnknown: 0 },
      policies: {
        recentOnly: { passesRecordedChecks: 1, blocked: 3, uncertain: 0 },
        allowAlreadyOpen: { passesRecordedChecks: 2, blocked: 2, uncertain: 0 },
      },
      stripAfter: { turnedOn: 1, remainedOff: 2, alreadyOn: 0, uncertain: 1 },
      coverage: { allSignalsKnownMs: 86400000, windowMs: 86400000, incompleteSignals: [] },
      examples: [{ entry: "closed", stripAfter: "uncertain" }, { entry: "alreadyOpen" }, { entry: "consumed" }, { entry: "recent", stripAfter: "turnedOn" }],
    });
    expect(JSON.stringify(evidence)).not.toMatch(/local fixture data|binary_sensor|last_reported|attributes/);
  });

  it("uses the inverted contact, rejects a tie and a timeout edge, and starts a fresh wait after a close and reopen", () => {
    const { run } = fixture({
      contact: [
        [0, "on"],
        [5, "off"],
        [7, "on"],
        [8, "off"],
        [10, "on"],
        [12, "off"],
        [15, "on"],
        [20, "off"],
      ],
      motion: [
        [0, "off"],
        [5, "on"],
        [6, "off"],
        [8.000001, "on"],
        [9, "off"],
        [12, "on"],
        [14, "off"],
        [30, "on"],
        [30.000001, "off"],
        [30.000002, "on"],
      ],
      illuminance: [
        [0, "8"],
        [2, "8", 0],
      ],
    });
    expect(run({ contactInverted: true, windowSeconds: 10 })).toMatchObject({
      motionEntries: 5,
      entry: { recent: 1, consumed: 0, alreadyOpen: 1, closed: 0, uncertain: 3 },
    });
    expect(run({ contactInverted: true, windowSeconds: 30 })).toMatchObject({
      motionEntries: 5,
      entry: { recent: 2, consumed: 1, alreadyOpen: 0, closed: 0, uncertain: 2 },
    });
  });

  it("treats an initial open contact only as a boundary state and never proves historical reporting freshness", () => {
    const { run, live } = fixture({
      contact: [[0, "on"]],
      motion: [
        [0, "off"],
        [9, "on"],
        [12, "off"],
        [21, "on"],
        [22, "off"],
        [310, "on"],
      ],
      illuminance: [
        [0, "8"],
        [2, "8", 0],
      ],
    });
    live.illuminance.lastReported = stamp(20);
    live.main.state = "unknown";
    expect(run()).toMatchObject({
      currentIssues: ["illuminance", "main"],
      motionEntries: 3,
      entry: { recent: 0, alreadyOpen: 2, uncertain: 1 },
      checks: { luxBelow: 2, luxUnknown: 1, contactReportUnknown: 2 },
      policies: { recentOnly: { passesRecordedChecks: 0, blocked: 2, uncertain: 1 }, allowAlreadyOpen: { passesRecordedChecks: 0, blocked: 0, uncertain: 3 } },
    });
  });

  it("leaves already-open motion uncertain when a recorded contact update is more than five minutes old, even with recent lux", () => {
    const { run } = fixture({
      contact: [
        [0, "off"],
        [1, "on"],
      ],
      motion: [
        [0, "off"],
        [301, "on"],
        [301.000001, "off"],
        [301.000002, "on"],
      ],
      illuminance: [
        [0, "8"],
        [300, "8", 0],
      ],
    });
    expect(run()).toMatchObject({
      entry: { alreadyOpen: 2 },
      checks: { contactReportUnknown: 1, luxBelow: 2 },
      policies: {
        recentOnly: { passesRecordedChecks: 0, blocked: 2, uncertain: 0 },
        allowAlreadyOpen: { passesRecordedChecks: 1, blocked: 0, uncertain: 1 },
      },
    });
  });

  it("does not use an initial illuminance row, tied updates, wrong units, an unknown motion onset or missing guard signals", () => {
    const { run } = fixture({
      contact: [[0, "on"]],
      motion: [
        [0, "off"],
        [1, "on"],
        [2, "off"],
        [3, "unknown"],
        [4, "on"],
        [8, "off"],
        [10, "on"],
        [11, "off"],
        [12, "on"],
        [13, "off"],
        [14, "on"],
      ],
      illuminance: [
        [0, "7"],
        [10, "3"],
        [11, "1", 11, "fc"],
        [13, "4"],
        [13, "3"],
      ],
      sun: [],
    });
    expect(run()).toMatchObject({
      kind: "observed",
      missingSignals: ["sun"],
      coverage: { allSignalsKnownMs: 0, incompleteSignals: ["motion", "illuminance", "sun"] },
      motionEntries: 4,
      uncertainMotionChanges: 2,
      checks: { luxUnknown: 4, luxBelow: 0, luxAtOrAbove: 0 },
      horizon: { night: 0, day: 0, unknown: 4 },
    });
  });

  it("counts pause, main, strip, lux and day blockers separately and leaves concurrent strip responses unattributed", () => {
    const { run } = fixture({
      contact: [
        [0, "on"],
        [2, "on", 0],
      ],
      motion: [
        [0, "off"],
        [25, "on"],
        [26, "off"],
        [27, "on"],
        [35, "off"],
        [36, "on"],
        [45, "off"],
        [55, "on"],
      ],
      illuminance: [
        [0, "8"],
        [1, "20"],
        [34, "1"],
      ],
      strip: [
        [0, "off"],
        [28, "on"],
        [50, "off"],
      ],
      pause: [
        [0, "on"],
        [35, "off"],
      ],
      main: [
        [0, "on"],
        [34, "off"],
      ],
      sun: [
        [0, "above_horizon"],
        [34, "below_horizon"],
      ],
    });
    expect(run()).toMatchObject({
      horizon: { night: 2, day: 2 },
      checks: { pauseOn: 2, mainOn: 2, stripOn: 1, luxBelow: 2, luxAtOrAbove: 2 },
      policies: { allowAlreadyOpen: { passesRecordedChecks: 1, blocked: 3, uncertain: 0 } },
      stripAfter: { turnedOn: 0, remainedOff: 1, alreadyOn: 1, uncertain: 2 },
    });
  });

  it("leaves a strip response uncertain when matching samples indicate a missing state change", () => {
    const { run } = fixture({
      motion: [
        [0, "off"],
        [10, "on"],
        [11, "off"],
        [25, "on"],
      ],
      strip: [
        [0, "off"],
        [9, "off", 0],
        [13, "off", 12],
        [26, "off", 12],
      ],
    });
    expect(run()).toMatchObject({
      stripAfter: { turnedOn: 0, remainedOff: 1, alreadyOn: 0, uncertain: 1 },
      coverage: { allSignalsKnownMs: 86400000 - 3999.999, incompleteSignals: ["strip"] },
    });
  });

  it.each(["main", "pause", "sun"] as const)("keeps %s uncertain between two matching reports with a newer change time", (key) => {
    const { run } = fixture({
      contact: [
        [0, "off"],
        [2, "on"],
      ],
      motion: [
        [0, "off"],
        [5, "on"],
        [6, "off"],
        [26, "on"],
      ],
      illuminance: [
        [0, "8"],
        [1, "7"],
      ],
      [key]: [
        [0, defaults[key]],
        [10, defaults[key], 8],
      ],
    });
    expect(run()).toMatchObject({
      entry: { recent: 1, alreadyOpen: 1 },
      coverage: { incompleteSignals: [key] },
      policies: {
        recentOnly: { passesRecordedChecks: 0, blocked: 1, uncertain: 1 },
        allowAlreadyOpen: { passesRecordedChecks: 1, blocked: 0, uncertain: 1 },
      },
    });
  });

  it("keeps earlier evidence before a delayed main-light state change and declines a later pass inside the gap", () => {
    const { run } = fixture({
      contact: [
        [0, "off"],
        [2, "on"],
        [6, "off"],
        [7, "on"],
      ],
      motion: [
        [0, "off"],
        [5, "on"],
        [6, "off"],
        [9, "on"],
      ],
      illuminance: [
        [0, "8"],
        [1, "7"],
      ],
      main: [
        [0, "off"],
        [10, "on", 8],
      ],
    });
    expect(run()).toMatchObject({
      entry: { recent: 2 },
      coverage: { allSignalsKnownMs: 86400000 - 2000, incompleteSignals: ["main"] },
      policies: { recentOnly: { passesRecordedChecks: 1, blocked: 0, uncertain: 1 } },
    });
  });

  it("keeps motion between a recorded main-off report and a newer unrecorded main-off report uncertain", () => {
    const { run, live } = fixture({
      contact: [
        [0, "off"],
        [2, "on"],
      ],
      motion: [
        [0, "off"],
        [5, "on"],
      ],
      illuminance: [
        [0, "8"],
        [1, "7"],
      ],
    });
    live.main.lastChanged = stamp(8);
    expect(run()).toMatchObject({
      checks: { mainOn: 0 },
      coverage: { allSignalsKnownMs: 0.001, incompleteSignals: ["main"] },
      policies: { recentOnly: { passesRecordedChecks: 0, blocked: 0, uncertain: 1 } },
    });
  });

  it("flags a delayed guard change that contradicts a previously confirmed state", () => {
    const { run } = fixture({
      contact: [
        [0, "off"],
        [2, "on"],
      ],
      motion: [
        [0, "off"],
        [5, "on"],
      ],
      illuminance: [
        [0, "8"],
        [1, "7"],
      ],
      main: [
        [0, "off"],
        [4, "off", 0],
        [10, "on", 2],
      ],
    });
    expect(run()).toMatchObject({
      checks: { mainOn: 0 },
      coverage: { incompleteSignals: ["main"] },
      policies: { recentOnly: { passesRecordedChecks: 0, blocked: 0, uncertain: 1 } },
    });
  });

  it("does not give a new lux change credit to an older reading hidden by a missing interval", () => {
    const { run } = fixture({
      contact: [
        [0, "off"],
        [2, "on"],
      ],
      motion: [
        [0, "off"],
        [5, "on"],
      ],
      illuminance: [
        [0, "8"],
        [1, "7"],
        [10, "7", 8],
      ],
    });
    expect(run()).toMatchObject({
      checks: { luxBelow: 0, luxUnknown: 1 },
      coverage: { incompleteSignals: ["illuminance"] },
      policies: { recentOnly: { passesRecordedChecks: 0, blocked: 0, uncertain: 1 } },
    });
  });

  it("uses the boundary row only as baseline and excludes events at the exact end of the Recorder window", () => {
    const { run } = fixture({
      motion: [
        [0, "on"],
        [1, "off"],
        [86_395, "on"],
        [86_398, "off"],
        [86_400, "on"],
      ],
      strip: [
        [0, "off"],
        [86_400, "on"],
      ],
      sun: [
        [0, "below_horizon"],
        [86_400, "unavailable"],
      ],
    });
    expect(run()).toMatchObject({
      motionEntries: 1,
      entry: { closed: 1 },
      stripAfter: { turnedOn: 0, remainedOff: 1, alreadyOn: 0, uncertain: 0 },
      coverage: { allSignalsKnownMs: 86400000, incompleteSignals: [] },
    });
  });

  it("counts neither a verified opening nor an unused wait through a contact or motion recording gap", () => {
    const { run: contactGap } = fixture({
      contact: [
        [0, "off"],
        [2, "on"],
        [10, "on", 8],
      ],
      motion: [
        [0, "off"],
        [5, "on"],
      ],
    });
    expect(contactGap()).toMatchObject({ entry: { recent: 0, uncertain: 1 }, coverage: { incompleteSignals: ["contact"] } });
    const { run: motionGap } = fixture({
      contact: [
        [0, "off"],
        [2, "on"],
      ],
      motion: [
        [0, "off"],
        [4, "off", 3],
        [5, "on"],
      ],
    });
    expect(motionGap()).toMatchObject({
      motionEntries: 1,
      uncertainMotionChanges: 1,
      entry: { recent: 0, uncertain: 1 },
      coverage: { incompleteSignals: ["motion"] },
    });
  });

  it("never reuses a wait if motion was unobserved, and retains good earlier evidence before a known recorder gap", () => {
    const { run, live } = fixture({
      contact: [
        [0, "off"],
        [2, "on"],
        [16, "off"],
        [18, "on"],
      ],
      motion: [
        [0, "off"],
        [3, "unknown"],
        [4, "off"],
        [5, "on"],
        [8, "off"],
        [20, "on"],
        [22, "off"],
        [80, "on"],
      ],
      illuminance: [
        [0, "8"],
        [1, "8", 0],
      ],
    });
    live.main.lastChanged = stamp(70);
    live.main.state = "on";
    expect(run()).toMatchObject({
      entry: { recent: 1, alreadyOpen: 1, uncertain: 1 },
      coverage: { incompleteSignals: ["motion", "main"] },
      policies: { allowAlreadyOpen: { passesRecordedChecks: 1, blocked: 0, uncertain: 2 } },
    });
  });

  it("will not treat a repeated open sample with a newer change time as either a verified trigger or continuous opening", () => {
    const { run, live } = fixture({
      contact: [
        [0, "on"],
        [50, "on", 48],
      ],
      motion: [
        [0, "off"],
        [51, "on"],
        [65, "off"],
        [71, "on"],
      ],
      illuminance: [
        [0, "8"],
        [1, "8", 0],
      ],
    });
    live.contact.state = "on";
    live.contact.lastReported = stamp(50);
    expect(run()).toMatchObject({
      currentIssues: ["contact"],
      entry: { recent: 0, alreadyOpen: 1, uncertain: 1 },
    });
  });

  it("reports empty, malformed and capped history without returning a partial count as complete", () => {
    const { body, live } = fixture();
    const run = (raw: unknown) => observeNightRoute(raw, live, policy, from, until, now);
    expect(run([])).toEqual({ kind: "no-history" });
    expect(run([...body, [{ entity_id: "light.other" }]])).toEqual({ kind: "history-unavailable" });
    expect(run([[{ ...body[0][0], entity_id: "light.other" }]])).toEqual({ kind: "history-unavailable" });
    expect(run([[...Array.from({ length: 6001 }, () => body[0][0])]])).toEqual({ kind: "history-limited" });
  });
});
