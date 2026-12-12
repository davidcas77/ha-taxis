import { describe, expect, it } from "vitest";

import { compareLuxHistory, exactLuxHistoryTime, luxHistoryEnd, luxHistoryPath } from "./automation-explanation-lux.ts";
import { assertRestRequest, HaRest } from "./rest.ts";

const sensor = "sensor.fixture_alternative_lux";
const start = "2026-03-05T13:04:05.123456Z";
const before = "2026-03-05T13:03:05.123456Z";
const after = "2026-03-05T13:04:05.143456Z";
const cutoff = { above: null, below: 50 };
const row = (state: string, lastUpdated = before, unit: string | null = "lx") => ({
  entity_id: sensor,
  state,
  last_updated: lastUpdated,
  last_changed: "2026-02-01T10:00:00Z",
  last_reported: "2026-03-05T14:00:00Z",
  attributes: { device_class: "illuminance", unit_of_measurement: unit, secret: "do_not_return" },
});
const changed = (state: string, at = after, unit: string | null = "lx") => ({ ...row(state, at, unit), last_changed: at });

describe("recorder lux comparison", () => {
  const compare = (rows: unknown[]) => compareLuxHistory([rows], sensor, start, cutoff, false);

  it("uses the last recorder update strictly before this run, with microsecond ordering", () => {
    expect(
      compare([
        row("21", "2026-03-05T13:04:05.123455Z"),
        changed("4", "2026-03-05T13:04:05.123457Z"),
        row("89", "2026-03-05T13:04:05.123454Z"),
        row("12", "2026-03-05T12:34:05.123455Z"),
      ]),
    ).toEqual({
      kind: "compared",
      value: 21,
      observedAt: "2026-03-05T13:04:05.123455Z",
      passed: true,
      changed: true,
      nearStart: {
        kind: "observed",
        observedAt: "2026-03-05T13:04:05.123457Z",
        elapsedMicros: 1,
        value: 4,
        valueChanged: true,
        thresholdChanged: false,
      },
    });
    expect(compare([row("101")])).toMatchObject({ kind: "compared", value: 101, passed: false, changed: false });
    expect(compare([row("50")])).toMatchObject({ kind: "compared", passed: false, changed: false });
    expect(compareLuxHistory([[row("30")]], sensor, start, { above: 30, below: 50 }, true)).toMatchObject({ passed: false, changed: true });
    expect(compareLuxHistory([[row("49.99")]], sensor, start, { above: 30, below: 50 }, false)).toMatchObject({ passed: true, changed: true });
  });

  it("keeps unavailable, unverified, stale, ambiguous, missing, and truncated evidence distinct", () => {
    expect(compare([])).toEqual({ kind: "no-history" });
    expect(compare([row("40", "2026-03-05T13:04:06.123457Z")])).toEqual({ kind: "no-history" });
    expect(compare([row("40", start)])).toEqual({ kind: "no-history", nearStart: { kind: "ambiguous" } });
    expect(compare([row("21"), row("22")])).toEqual({ kind: "ambiguous" });
    expect(compare([row("21"), row("22"), row("101", "2026-03-05T13:03:09.000Z")])).toMatchObject({ kind: "compared", value: 101 });
    expect(compare([row("21"), row("unavailable", "2026-03-05T13:03:09.000Z")])).toMatchObject({ kind: "reading-unavailable" });
    expect(compare([row("unknown")])).toEqual({ kind: "reading-unavailable", observedAt: before });
    expect(compare([row("-1")])).toEqual({ kind: "reading-unavailable", observedAt: before });
    expect(compare([row(" "), row("1e999", "2026-03-05T13:04:04.000Z")])).toMatchObject({ kind: "reading-unavailable" });
    expect(compare([row("21", before, null)])).toEqual({ kind: "unit-unverified", observedAt: before });
    expect(compare([row("21", before, "fc")])).toEqual({ kind: "unit-unverified", observedAt: before });
    expect(compare([row("21", "2026-03-05T12:59:05.123455Z")])).toEqual({ kind: "stale", observedAt: "2026-03-05T12:59:05.123455Z" });
    expect(compare([row("21", "2026-03-05T12:59:05.123456Z")])).toMatchObject({ kind: "compared" });
    expect(compare([{ ...row("21"), entity_id: "sensor.unrelated" }])).toEqual({ kind: "history-unavailable" });
    expect(compare([{ ...row("21"), last_updated: undefined }])).toEqual({ kind: "history-unavailable" });
    expect(compareLuxHistory(null, sensor, start, cutoff, false)).toEqual({ kind: "history-unavailable" });
    expect(compare(Array.from({ length: 2049 }, () => row("21")))).toEqual({ kind: "history-limited" });
  });

  it("reports a unique changed reading 20 ms later without substituting it for the pre-run baseline", () => {
    expect(compare([changed("80"), row("21"), changed("5", "2026-03-05T13:04:06.123457Z")])).toEqual({
      kind: "compared",
      value: 21,
      observedAt: before,
      passed: true,
      changed: true,
      nearStart: { kind: "observed", observedAt: after, elapsedMicros: 20_000, value: 80, valueChanged: true, thresholdChanged: true },
    });
    expect(compare([row("21"), row("21", after)])).toMatchObject({
      kind: "compared",
      nearStart: { kind: "observed", elapsedMicros: 20_000, valueChanged: false, thresholdChanged: false },
    });
    expect(compare([changed("80", "2026-03-05T13:04:06.123456Z")])).toMatchObject({
      kind: "no-history",
      nearStart: { kind: "observed", elapsedMicros: 1_000_000, thresholdChanged: null },
    });
    expect(compare([row("21", "2026-03-05T12:59:05.123455Z"), changed("80")])).toMatchObject({
      kind: "stale",
      nearStart: { kind: "observed", thresholdChanged: null },
    });
  });

  it("preserves a valid baseline but suppresses threshold claims for tied, multiple, invalid or conflicting near-start updates", () => {
    for (const alternatives of [
      [row("90", start)],
      [changed("80"), changed("80")],
      [changed("80"), changed("21")],
      [changed("80"), changed("21", "2026-03-05T13:04:05.800Z")],
      [{ ...changed("80"), last_changed: "2026-03-05T13:04:05.300Z" }],
      [row("80", after)],
    ]) {
      expect(compare([row("21"), ...alternatives])).toMatchObject({ kind: "compared", value: 21, nearStart: { kind: "ambiguous" } });
    }
    for (const state of ["unavailable", "unknown", "-10", "1e999"]) {
      expect(compare([row("21"), changed(state)])).toMatchObject({ kind: "compared", value: 21, nearStart: { kind: "reading-unavailable" } });
    }
    expect(compare([row("21"), changed("80", after, "fc")])).toMatchObject({ kind: "compared", nearStart: { kind: "unit-unverified" } });
    expect(compareLuxHistory([[row("21"), changed("80")]], sensor, start, cutoff, false, "2026-03-05T13:04:05.140Z")).not.toHaveProperty("nearStart");
  });

  it("normalizes offsets and rejects malformed dates and times", () => {
    expect(exactLuxHistoryTime("2026-03-05T15:04:05.123456+02:00")).toBe(start);
    expect(exactLuxHistoryTime("2026-02-31T12:00:00Z")).toBeNull();
    expect(exactLuxHistoryTime("2026-03-05T13:04:05")).toBeNull();
    expect(luxHistoryEnd(start)).toBe("2026-03-05T13:04:06.123456Z");
    expect(luxHistoryEnd(start, Date.parse(after))).toBe("2026-03-05T13:04:05.143Z");
    expect(luxHistoryEnd(start, Date.parse(start))).toBeNull();
    expect(luxHistoryEnd("2026-02-31T12:00:00Z")).toBeNull();
  });
});

describe("lux history transport", () => {
  const path = luxHistoryPath(sensor, luxHistoryEnd(start)!);

  it("allows exactly one sensor in the fixed half-hour window with full attributes, no initial state and no writes", () => {
    expect(() => assertRestRequest("GET", path)).not.toThrow();
    for (const bad of [
      path + "&minimal_response",
      path + "&some_hint=1",
      path.replace("skip_initial_state=1&", ""),
      path.replace(sensor, sensor + "%2Csensor.other"),
      path.replace(sensor, "person.owner"),
      path.replace("12%3A34", "12%3A33"),
    ]) {
      expect(() => assertRestRequest("GET", bad)).toThrow(/Refusing/);
    }
    expect(() => assertRestRequest("GET", path, {})).toThrow(/Refusing/);
    expect(() => assertRestRequest("POST", path)).toThrow(/Refusing/);
  });

  it("inherits the no-redirect and bounded response protections", async () => {
    const fakeFetch: typeof fetch = async (_url, init) => {
      expect(init).toMatchObject({ method: "GET", redirect: "error", body: undefined });
      return new Response(" ".repeat(512 * 1024 + 1));
    };
    const rest = new HaRest("http://mock.test/api", "test-token", fakeFetch);
    await expect(rest.request("GET", path)).resolves.toEqual({ status: 413, body: null });
  });
});
