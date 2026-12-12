import { describe, expect, it, vi } from "vitest";

import { buildMockRegistry, handleMockRest, withMotionObservationDemo, withRecipeDemo } from "../../scripts/mock-ha-core.ts";
import type { HaClient } from "../context.ts";
import { assertRestRequest, HaRest } from "../ha/rest.ts";
import { roomOccupancyHistoryPath } from "../ha/room-occupancy-history.ts";
import { readOnlyRest } from "../ha/write-access.ts";
import { buildHierarchy } from "../model/hierarchy.ts";
import { roomOccupancyRoutes } from "./room-occupancy.ts";

const clock = Date.parse("2026-03-06T00:00:05.000Z");
const base = "/rooms/kitchen/occupancy-history";
const occupancy = "binary_sensor.kitchen_occupied";
const flag = "input_boolean.fixture_occupancy";
const motion = "binary_sensor.kitchen_motion";
const recent = "binary_sensor.fixture_recent_motion";
const third = "binary_sensor.fixture_workstation_activity";
const timer = "timer.fixture_occupancy_hold";
const headers = { "x-taxis-request": "1" };
const fixtureState = { occupancy, motion, third, hours: "8" };
const until = "2026-03-06T00:00:00.000Z";
const from = "2026-03-05T16:00:00.000Z";
const weekFrom = "2026-02-27T00:00:00.000Z";

function setup() {
  const raw = withRecipeDemo(buildMockRegistry());
  raw.entities.push(
    { entity_id: flag, platform: "input_boolean" },
    { entity_id: third, platform: "demo" },
    { entity_id: timer, platform: "timer" },
    { entity_id: recent, platform: "template", area_id: "kitchen" },
  );
  raw.states.push(
    { entity_id: flag, state: "on" },
    { entity_id: third, state: "off" },
    { entity_id: timer, state: "idle" },
    { entity_id: recent, state: "off" },
  );
  const read = vi.fn(async (_fresh: boolean) => ({
    read: { raw, live: buildHierarchy(raw, new Date(clock).toISOString()) },
    cached: false,
  }));
  const backgroundReadGuard = vi.fn<() => (() => boolean) | null>(() => () => true);
  const fetcher = vi.fn<typeof fetch>(async () => Response.json([]));
  const app = roomOccupancyRoutes({
    clock: () => clock,
    ha: {} as HaClient,
    rest: readOnlyRest(new HaRest("http://mock.test/api", "test-token", fetcher)),
    reader: { read, backgroundReadGuard },
    redact: (value) => value.replaceAll("test_secret", "***"),
  });
  const get = (selected: Record<string, string> = fixtureState, path = base) => app.request(path + "?" + new URLSearchParams(selected), { headers });
  return { app, raw, get, read, backgroundReadGuard, fetcher };
}

const log = (id: string, value: string) => [{ entity_id: id, state: value, last_changed: from, attributes: { private: "test_secret" } }];

describe("room occupancy history route", () => {
  it("uses a fresh live read and sends exactly one recorder GET for the explicitly selected signals", async () => {
    const { get, read, fetcher, raw } = setup();
    raw.states.find(({ entity_id }) => entity_id === occupancy)!.state = "on";
    fetcher.mockResolvedValueOnce(Response.json([log(occupancy, "on"), log(motion, "off"), log(third, "off")]));
    const result = await get();
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
    const payload = await result.json();
    expect(payload).toMatchObject({
      ok: true,
      from,
      until,
      observation: { kind: "observed", motionClearMs: 8 * 3_600_000, third: { kind: "binary", offMs: 8 * 3_600_000 } },
    });
    expect(payload).not.toHaveProperty("excluded");
    expect(JSON.stringify(payload)).not.toMatch(/last_changed|attributes|authorization|test_secret/i);
    expect(read).toHaveBeenCalledExactlyOnceWith(true);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      "http://mock.test/api" + roomOccupancyHistoryPath([occupancy, motion, third], from, until),
      expect.objectContaining({ method: "GET", redirect: "error", body: undefined }),
    );
  });

  it("applies and echoes one confirmed exclusion without changing the recorder request", async () => {
    const { get, read, fetcher, raw } = setup();
    raw.states.find(({ entity_id }) => entity_id === occupancy)!.state = "on";
    const excludeFrom = "2026-03-05T17:00:00.000Z";
    const excludeUntil = "2026-03-05T21:00:00.500Z";
    fetcher.mockResolvedValueOnce(Response.json([log(occupancy, "on"), log(motion, "off"), log(third, "off")]));
    const response = await get({ ...fixtureState, excludeFrom, excludeUntil });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      from,
      until,
      excluded: { from: excludeFrom, until: excludeUntil },
      observation: { kind: "observed", pairKnownMs: 14_399_500, longestClear: { from: excludeUntil, until, durationMs: 10_799_500 } },
    });
    expect(read).toHaveBeenCalledExactlyOnceWith(true);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      "http://mock.test/api" + roomOccupancyHistoryPath([occupancy, motion, third], from, until),
      expect.objectContaining({ method: "GET", redirect: "error", body: undefined }),
    );
  });

  it("rejects missing, duplicate, malformed and out-of-window outage bounds before reading", async () => {
    const { app, get, read, fetcher } = setup();
    const excludeFrom = "2026-03-05T17:00:00.000Z";
    const excludeUntil = "2026-03-05T21:00:00.000Z";
    const invalidExclusions: Record<string, string>[] = [
      { excludeFrom },
      { excludeUntil },
      { excludeFrom: "2026-02-29T17:00:00.000Z", excludeUntil },
      { excludeFrom: "2026-03-05T17:00:00.000+00:00", excludeUntil },
      { excludeFrom: "2026-03-05T17:00:00", excludeUntil },
      { excludeFrom: from, excludeUntil },
      { excludeFrom, excludeUntil: until },
      { excludeFrom, excludeUntil: "2026-03-06T00:00:00.001Z" },
      { excludeFrom, excludeUntil: excludeFrom },
      { excludeFrom: excludeUntil, excludeUntil: excludeFrom },
    ];
    for (const invalid of invalidExclusions) expect((await get({ ...fixtureState, ...invalid })).status).toBe(400);
    const duplicated = new URLSearchParams({ ...fixtureState, excludeFrom, excludeUntil });
    duplicated.append("excludeUntil", excludeUntil);
    expect((await app.request(base + "?" + duplicated, { headers })).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("accepts an unassigned input_boolean flag, assigned classless motion helper and unassigned hold timer", async () => {
    const { get, fetcher } = setup();
    fetcher.mockResolvedValueOnce(Response.json([log(flag, "on"), log(recent, "off"), log(timer, "idle")]));
    const response = await get({ ...fixtureState, occupancy: flag, motion: recent, third: timer });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      observation: { kind: "observed", third: { kind: "timer", activeMs: 0, idleMs: 8 * 3_600_000, pausedMs: 0, unknownMs: 0 } },
    });
  });

  it("keeps both opt-in demo comparisons visible in one eight-hour query after over two hours of uptime", async () => {
    const { get, raw, fetcher } = setup();
    withMotionObservationDemo(raw, clock - (2 * 60 + 10) * 60_000);
    fetcher.mockImplementationOnce(async (url, init) => {
      const { pathname, search } = new URL(String(url));
      const response = handleMockRest(raw, init?.method ?? "GET", pathname + search, init?.body);
      return Response.json(response.body, { status: response.status });
    });
    const response = await get(
      { hours: "8", occupancy: "input_boolean.demo_hallway_occupied", motion: "binary_sensor.demo_motion_group", third: "binary_sensor.demo_hallway_presence" },
      "/rooms/hallway/occupancy-history",
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      observation: {
        kind: "observed",
        pairKnownMs: 8 * 3_600_000,
        motionClearMs: 20 * 60_000 - 50_000,
        third: { kind: "binary", occupancyOffWhileOnMs: 5 * 60_000, jointKnownMs: 8 * 3_600_000 },
        issues: [],
      },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("uses one exact recorder request for a seven-day audit of four selected room signals", async () => {
    const { get, raw, read, fetcher } = setup();
    withMotionObservationDemo(raw, clock - (2 * 60 + 10) * 60_000);
    const selected = {
      hours: "168",
      occupancy: "input_boolean.demo_hallway_occupied",
      motion: "binary_sensor.demo_motion_group",
      third: "binary_sensor.demo_hallway_presence",
      timer: "timer.demo_hallway_hold",
    };
    fetcher.mockImplementationOnce(async (url, init) => {
      const { pathname, search } = new URL(String(url));
      const response = handleMockRest(raw, init?.method ?? "GET", pathname + search, init?.body);
      return Response.json(response.body, { status: response.status });
    });
    const response = await get(selected, "/rooms/hallway/occupancy-history");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      from: weekFrom,
      until,
      observation: {
        kind: "observed",
        pairKnownMs: 168 * 3_600_000,
        third: { kind: "binary" },
        timer: { kind: "timer", activeMs: 5 * 60_000 },
        patterns: {
          occupiedClearIdle: { sustainedCount: 3 },
          binaryToOccupancy: {
            jointKnownMs: 168 * 3_600_000,
            on: { binary: 2, occupancy: 2, matched: 1, tied: 0 },
            off: { binary: 2, occupancy: 2, matched: 1, tied: 1 },
          },
          allKnownMs: 168 * 3_600_000,
        },
        issues: [],
      },
    });
    expect(read).toHaveBeenCalledExactlyOnceWith(true);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      "http://mock.test/api" + roomOccupancyHistoryPath([selected.occupancy, selected.motion, selected.third, selected.timer], weekFrom, until),
      expect.objectContaining({ method: "GET", redirect: "error", body: undefined }),
    );
  });

  it("shows a recent unavailable binary warning while keeping completed historical intervals", async () => {
    const { get, fetcher, raw } = setup();
    raw.states.find(({ entity_id }) => entity_id === occupancy)!.state = "on";
    const live = raw.states.find(({ entity_id }) => entity_id === third)!;
    live.state = "unavailable";
    live.last_changed = "2026-03-06T00:00:02.000Z";
    const day = "2026-03-05T00:00:00.000Z";
    const series = [
      [{ ...log(occupancy, "on")[0], last_changed: weekFrom }],
      [{ ...log(motion, "off")[0], last_changed: weekFrom }],
      [
        { ...log(third, "on")[0], last_changed: weekFrom },
        { state: "off", last_changed: day },
      ],
    ];
    fetcher.mockResolvedValueOnce(Response.json(series));
    const response = await get({ ...fixtureState, hours: "168" });
    expect(await response.json()).toMatchObject({
      ok: true,
      observation: {
        kind: "observed",
        currentIssues: ["third"],
        patterns: {
          occupiedClearBinaryOn: { totalMs: 6 * 24 * 3_600_000, sustainedCount: 1 },
          binaryToOccupancy: { jointKnownMs: 168 * 3_600_000 },
        },
        issues: [],
      },
    });
    live.last_changed = "2026-03-05T23:59:58.000Z";
    fetcher.mockResolvedValueOnce(Response.json(series));
    expect(await (await get({ ...fixtureState, hours: "168" })).json()).toMatchObject({
      observation: {
        currentIssues: ["third"],
        patterns: { binaryToOccupancy: { jointKnownMs: 6 * 24 * 3_600_000 } },
        issues: [{ signal: "third", reason: "recorder-gap" }],
      },
    });
  });

  it("rejects foreign, hidden, mismatched and untrusted selections before calling Recorder", async () => {
    const { app, get, read, raw, fetcher } = setup();
    const path = base + "?" + new URLSearchParams(fixtureState);
    expect((await app.request(path)).status).toBe(400);
    expect((await app.request(path, { method: "POST", headers })).status).toBe(404);
    expect((await app.request(path + "&third=" + third, { headers })).status).toBe(400);
    const invalidSelections: Record<string, string>[] = [
      { ...fixtureState, occupancy: "timer.fixture_occupancy_hold" },
      { ...fixtureState, motion: flag },
      { ...fixtureState, third: motion },
      { ...fixtureState, hours: "25" },
      { ...fixtureState, hours: "169" },
      { ...fixtureState, hours: "0168" },
      { ...fixtureState, from: "2026-01-01" },
      { ...fixtureState, third: "binary_sensor.test_secret" },
      { hours: "168", occupancy, motion, timer },
      { ...fixtureState, third: timer, timer },
      { ...fixtureState, third: timer, timer: "timer.other" },
      { ...fixtureState, timer: third },
    ];
    for (const invalid of invalidSelections) expect((await get(invalid)).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
    for (const mismatched of [
      { ...fixtureState, motion: "binary_sensor.hall_motion" },
      { ...fixtureState, third: "binary_sensor.kitchen_leak" },
      { ...fixtureState, occupancy: "binary_sensor.kitchen_presence" },
    ])
      expect((await get(mismatched)).status).toBe(404);
    expect((await get(fixtureState, base.replace("kitchen", "unknown-room"))).status).toBe(404);
    raw.entities.find(({ entity_id }) => entity_id === third)!.hidden_by = "user";
    expect((await get()).status).toBe(404);
    raw.entities.find(({ entity_id }) => entity_id === timer)!.area_id = "living_room";
    expect((await get({ ...fixtureState, third: timer })).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("guards Apply, rejects stale snapshot evidence and reports an unavailable current signal", async () => {
    const { get, read, raw, backgroundReadGuard, fetcher } = setup();
    backgroundReadGuard.mockReturnValueOnce(null);
    expect((await get()).status).toBe(409);
    expect(read).not.toHaveBeenCalled();
    const fallback = await read(true);
    read.mockResolvedValueOnce({ ...fallback, cached: true });
    expect((await get()).status).toBe(502);
    raw.states.find(({ entity_id }) => entity_id === third)!.state = "unavailable";
    expect(await (await get()).json()).toMatchObject({ observation: { kind: "current-issues", signals: ["third"] } });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("serializes concurrent history calls, discards evidence if Apply starts, and reports limited reads", async () => {
    const { get, backgroundReadGuard, fetcher } = setup();
    let finish!: (response: Response) => void;
    fetcher.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    backgroundReadGuard.mockReturnValueOnce(vi.fn().mockReturnValueOnce(true).mockReturnValue(false));
    const week = { ...fixtureState, hours: "168", timer };
    const first = get(week);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect((await get(week)).status).toBe(429);
    finish(Response.json([]));
    expect((await first).status).toBe(409);
    fetcher.mockResolvedValueOnce(new Response("", { status: 206 }));
    expect(await (await get(week)).json()).toMatchObject({ observation: { kind: "history-limited" } });
    fetcher.mockResolvedValueOnce(new Response(" ".repeat(512 * 1024 + 1)));
    expect(await (await get(week)).json()).toMatchObject({ observation: { kind: "history-limited" } });
  });

  it("allowlists only the exact fixed windows and permits helper domains in their slots", () => {
    const hour = 3_600_000;
    const start = (hours: number) => new Date(Date.parse(until) - hours * hour).toISOString();
    const ids = [flag, recent, timer];
    for (const option of [1, 8, 24, 168]) {
      for (const selection of [ids, [flag, recent], [flag, recent, third], [flag, recent, third, timer]])
        expect(() => assertRestRequest("GET", roomOccupancyHistoryPath(selection, start(option), until))).not.toThrow();
    }
    for (const bad of [
      roomOccupancyHistoryPath(ids, start(2), until),
      roomOccupancyHistoryPath(ids, start(25), until),
      roomOccupancyHistoryPath(ids, start(167), until),
      roomOccupancyHistoryPath(ids, start(169), until),
      roomOccupancyHistoryPath([recent, flag, timer], from, until),
      roomOccupancyHistoryPath([timer, recent, flag], from, until),
      roomOccupancyHistoryPath([occupancy, motion, timer, third], weekFrom, until),
      roomOccupancyHistoryPath([occupancy, motion, timer, "timer.other"], weekFrom, until),
      roomOccupancyHistoryPath([occupancy, motion, motion, timer], weekFrom, until),
      roomOccupancyHistoryPath([occupancy, motion, third, timer, "timer.other"], weekFrom, until),
      roomOccupancyHistoryPath([occupancy, occupancy], from, until),
      roomOccupancyHistoryPath(ids, from, until) + "&skip_initial_state=1",
    ])
      expect(() => assertRestRequest("GET", bad)).toThrow(/Refusing/);
    const allowed = roomOccupancyHistoryPath(ids, from, until);
    expect(() => assertRestRequest("GET", allowed, {})).toThrow(/Refusing/);
    expect(() => assertRestRequest("POST", allowed)).toThrow(/Refusing/);
  });
});
