import { describe, expect, it, vi } from "vitest";
import { buildMockRegistry, handleMockRest, withMotionObservationDemo } from "../../scripts/mock-ha-core.ts";
import type { HaClient } from "../context.ts";
import { floorPlanLinkHistoryPath, FLOOR_PLAN_LINK_HISTORY_WINDOW_MS, isFloorPlanLinkHistoryPath } from "../ha/floor-plan-link-history.ts";
import { assertRestRequest, HaRest } from "../ha/rest.ts";
import { readOnlyRest } from "../ha/write-access.ts";
import { buildHierarchy } from "../model/hierarchy.ts";
import { floorPlanLinkHistoryRoutes } from "./floor-plan-link-history.ts";

const motion = "binary_sensor.kitchen_motion";
const presence = "binary_sensor.kitchen_presence";
const contact = "binary_sensor.demo_kitchen_window";
const balcony = "binary_sensor.living_balcony_door";
const main = "light.kitchen_main";
const cabinet = "light.kitchen_under_cabinet";
const relay = "switch.spare_plug";
const until = "2026-03-06T00:00:00.000Z";
const from = "2026-02-27T00:00:00.000Z";
const path = "/floor-plan/link-history";
const headers = { "x-taxis-request": "1", "content-type": "application/json" };
const fixtureIds = [motion, presence, contact, main, cabinet, balcony, relay];

function fixture() {
  const raw = withMotionObservationDemo(buildMockRegistry(), Date.parse(until) - 3 * 3_600_000);
  const read = vi.fn(async (_force: boolean) => ({ read: { live: buildHierarchy(raw, until), raw }, cached: false }));
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    const endpoint = new URL(String(url));
    const reply = handleMockRest(raw, "GET", endpoint.pathname + endpoint.search, undefined);
    return Response.json(reply.body, { status: reply.status });
  });
  const guard = vi.fn<() => (() => boolean) | null>(() => () => true);
  const command = vi.fn();
  const write = vi.fn();
  const app = floorPlanLinkHistoryRoutes({
    clock: () => Date.parse(until) + 5000,
    ha: { command, write } as HaClient,
    rest: readOnlyRest(new HaRest("http://mock.test/api", "example-token", fetcher, 90_000)),
    reader: { read, backgroundReadGuard: guard },
    redact: (value) => value.replaceAll("secret_fixture", "***"),
  });
  const post = (body: unknown, route = path, requestHeaders: Record<string, string> = headers) =>
    app.request(route, { method: "POST", headers: requestHeaders, body: JSON.stringify(body) });
  const get = (entities = fixtureIds) => post({ entities });
  const add = (entityId: string, deviceClass?: string) => {
    raw.entities.push({ entity_id: entityId, platform: "mqtt", area_id: "kitchen", original_device_class: deviceClass });
    raw.states.push({ entity_id: entityId, state: "off", attributes: deviceClass ? { device_class: deviceClass } : {} });
  };
  return { app, raw, read, guard, fetcher, post, get, command, write, add };
}

describe("whole-drawing linked channel history", () => {
  it("verifies the live registry and returns only bounded counts across areas and an unassigned switch", async () => {
    const t = fixture();
    const res = await t.get();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const result = await res.json();
    expect(result).toEqual({
      ok: true,
      from,
      until,
      channels: [
        summary(motion, "motion", "kitchen", "changed", 3, FLOOR_PLAN_LINK_HISTORY_WINDOW_MS - 3_600_000, true),
        summary(presence, "presence", "kitchen", "steady"),
        summary(contact, "contact", "kitchen", "changed", 2),
        summary(main, "light", "kitchen", "changed", 4),
        summary(cabinet, "light", "kitchen", "no-data", 0, 0, true),
        summary(balcony, "contact", "living_room", "changed", 2),
        summary(relay, "switch", null, "steady"),
      ],
      interruptions: { total: 0, recent: [] },
    });
    expect(t.read).toHaveBeenCalledExactlyOnceWith(true);
    expect(t.fetcher).toHaveBeenCalledExactlyOnceWith(
      "http://mock.test/api" + floorPlanLinkHistoryPath(fixtureIds, from, until),
      expect.objectContaining({ method: "GET", body: undefined, redirect: "error", signal: expect.any(AbortSignal) }),
    );
    expect(t.command).not.toHaveBeenCalled();
    expect(t.write).not.toHaveBeenCalled();
  });

  it("combines eligible transitions across Recorder chunks and preserves each channel's history and live flags", async () => {
    const t = fixture();
    const extras = ["switch.extra_first", "switch.extra_second"];
    extras.forEach((id) => t.add(id));
    const live = t.raw.states.find(({ entity_id }) => entity_id === presence)!;
    live.state = "unavailable";
    live.last_changed = "2026-03-06T00:00:04.000Z";
    fixtureHistory(t, {
      [main]: [recorded(main, "off", 0), recorded(main, "unavailable", 60), recorded(main, "unknown", 61), recorded(main, "off", 70)],
      [balcony]: [recorded(balcony, "on", 0), recorded(balcony, "unavailable", 180)],
      [presence]: [recorded(presence, "off", 0), recorded(presence, "unknown", 62), recorded(presence, "unknown", 62)],
      [relay]: [recorded(relay, "off", 0), recorded(relay, "unavailable", 60)],
    });
    const result = await (await t.get([...fixtureIds, ...extras])).json();
    expect(t.fetcher.mock.calls.map(([url]) => new URL(String(url)).searchParams.get("filter_entity_id")?.split(","))).toEqual([
      expect.arrayContaining([main, balcony, relay]),
      [presence],
    ]);
    expect(result.interruptions).toEqual({ total: 1, recent: [{ at: historyTime(60), channelCount: 3, areaCount: 2 }] });
    expect(result.channels.find((row: { entityId: string }) => row.entityId === presence)).toEqual(
      expect.objectContaining({ status: "steady", changeCount: 0, knownMs: 62_000, hasGaps: true, currentUnavailable: true }),
    );
    expect(t.command).not.toHaveBeenCalled();
    expect(t.write).not.toHaveBeenCalled();
  });

  it.each([
    ["carry-in outage", [recorded(balcony, "unavailable", 0), recorded(balcony, "unknown", 60)]],
    ["first known timestamp missing", [recorded(balcony, "unavailable", 60)]],
    ["attribute update", [recorded(balcony, "off", 0), { ...recorded(balcony, "unknown", 50), last_updated: historyTime(60) }]],
    ["restored row", [recorded(balcony, "off", 0), { ...recorded(balcony, "unknown", 60), attributes: { restored: true } }]],
    ["class mismatch", [recorded(balcony, "off", 0), { ...recorded(balcony, "unknown", 60), attributes: { device_class: "motion" } }]],
    ["malformed time", [recorded(balcony, "off", 0), { ...recorded(balcony, "unknown", 60), last_changed: "bad time", last_updated: historyTime(60) }]],
    ["ambiguous same-time rows", [recorded(balcony, "off", 0), recorded(balcony, "unavailable", 60), recorded(balcony, "unknown", 60)]],
    ["unreliable previous state", [recorded(balcony, "off", 0), recorded(balcony, "bad state", 55), recorded(balcony, "unknown", 60)]],
    ["invalid entire batch", [recorded(balcony, "off", 0), recorded(balcony, "unavailable", 60), recorded("light.foreign", "off", 61)]],
  ])("excludes an interruption candidate with a %s", async (_label, balconyRows) => {
    const t = fixture();
    fixtureHistory(t, {
      [presence]: [recorded(presence, "off", 0), recorded(presence, "unavailable", 60)],
      [main]: [recorded(main, "off", 0), recorded(main, "unknown", 60)],
      [balcony]: balconyRows,
    });
    const result = await (await t.get([presence, main, balcony])).json();
    expect(result.interruptions).toEqual({ total: 0, recent: [] });
  });

  it("requires distinct channels with known areas and skips an unrelated early event without chaining the next event", async () => {
    const t = fixture();
    const first = [recorded(motion, "off", 0), recorded(motion, "unavailable", 30), recorded(motion, "off", 40), recorded(motion, "unavailable", 60)];
    const second = [recorded(main, "off", 0), recorded(main, "unavailable", 150)];
    fixtureHistory(t, {
      [motion]: first,
      [main]: second,
      [contact]: [recorded(contact, "off", 0), recorded(contact, "unavailable", 90)],
      [relay]: [recorded(relay, "off", 0), recorded(relay, "unavailable", 80)],
      [balcony]: [recorded(balcony, "off", 0), recorded(balcony, "unavailable", 180)],
      [presence]: [recorded(presence, "off", 0), recorded(presence, "unavailable", 181)],
    });
    const noMatch = await (await t.get([motion, main, relay])).json();
    expect(noMatch.interruptions).toEqual({ total: 0, recent: [] });
    const sameArea = await (await t.get([motion, main, contact])).json();
    expect(sameArea.interruptions).toEqual({ total: 0, recent: [] });
    const match = await (await t.get([motion, main, relay, balcony, presence])).json();
    expect(match.interruptions).toEqual({ total: 1, recent: [{ at: historyTime(60), channelCount: 3, areaCount: 2 }] });
  });

  it("counts every matched window and includes only the ten newest timestamp-and-count summaries", async () => {
    const t = fixture();
    const ids = [balcony, main, motion];
    const seconds = Array.from({ length: 12 }, (_, i) => (i + 1) * 600);
    fixtureHistory(t, Object.fromEntries(ids.map((id) => [id, seconds.flatMap((at) => [recorded(id, "off", at - 5), recorded(id, "unavailable", at)])])));
    const result = await (await t.get(ids)).json();
    expect(result.interruptions).toEqual({
      total: 12,
      recent: seconds
        .slice(2)
        .reverse()
        .map((at) => ({ at: historyTime(at), channelCount: 3, areaCount: 2 })),
    });
  });

  it("checks bounds, header, media type and exact request shape before contacting HA", async () => {
    const t = fixture();
    for (const body of [
      null,
      [],
      {},
      { entities: [] },
      { entities: [7] },
      { entities: [main, main] },
      { entities: [main], geometry: {} },
      { entities: [main], area: "kitchen" },
      { entities: [main], from },
      { entities: ["camera.porch"] },
      { entities: ["sensor.kitchen_illuminance"] },
      { entities: ["light.secret_fixture"] },
      { entities: ["switch.spare_plug\n"] },
      { entities: ["light." + "a".repeat(250)] },
      { entities: Array.from({ length: 65 }, (_, i) => "light.test" + i) },
    ])
      expect((await t.post(body)).status).toBe(400);
    expect((await t.post({ entities: [main] }, path + "?")).status).toBe(400);
    expect((await t.post({ entities: [main] }, path + "?ignored=1")).status).toBe(400);
    expect((await t.post({ entities: [main] }, path, { "content-type": "application/json" })).status).toBe(400);
    expect((await t.post({ entities: [main] }, path, { ...headers, "content-type": "text/plain" })).status).toBe(400);
    expect((await t.post({ entities: "x".repeat(20_000) })).status).toBe(413);
    expect((await t.app.request(path, { method: "GET", headers })).status).toBe(404);
    expect(t.read).not.toHaveBeenCalled();
    expect(t.fetcher).not.toHaveBeenCalled();
  });

  it("checks native roles, excludes invalid sources individually and retains eligible unavailable history", async () => {
    const t = fixture();
    const invalid = ["binary_sensor.missing", "binary_sensor.porch_camera_motion", "light.downstairs", "binary_sensor.kitchen_any_motion"];
    for (const patch of [
      { platform: "template" },
      { platform: "switch_as_x" },
      { disabled_by: "user" },
      { hidden_by: "integration" },
      { entity_category: "diagnostic" },
      { device_class: "vibration" },
    ]) {
      const id = "binary_sensor.invalid" + invalid.length;
      t.add(id, "motion");
      Object.assign(t.raw.entities.at(-1)!, patch);
      // Home Assistant reports the user's class in the state.
      if ("device_class" in patch) t.raw.states.at(-1)!.attributes!.device_class = patch.device_class;
      invalid.push(id);
    }
    const restored = "binary_sensor.restored_contact";
    t.add(restored, "opening");
    t.raw.states.at(-1)!.attributes!.restored = true;
    invalid.push(restored);
    const alarm = "switch.unrelated_alarm";
    t.add(alarm, "alarm");
    invalid.push(alarm);
    const tilt = "binary_sensor.native_tilt";
    t.add(tilt, "tilt");
    const state = t.raw.states.find(({ entity_id }) => entity_id === motion)!;
    state.state = "unavailable";
    // A current outage after the recorded window does not erase the earlier evidence.
    state.last_changed = "2026-03-06T00:00:04.000Z";
    const result = await (await t.get([...invalid, tilt, motion])).json();
    expect(result.channels.slice(0, -2)).toEqual(invalid.map((entity) => summary(entity, null, null, "ineligible", 0, 0)));
    expect(result.channels.at(-2)).toMatchObject({ entityId: tilt, kind: "tilt", status: "no-data" });
    expect(result.channels.at(-1)).toMatchObject({ entityId: motion, kind: "motion", status: "changed", changeCount: 3, currentUnavailable: true });
    expect(t.fetcher).toHaveBeenCalledExactlyOnceWith("http://mock.test/api" + floorPlanLinkHistoryPath([tilt, motion], from, until), expect.any(Object));
  });

  it("reads at most eight channels per GET and returns later evidence after failed, capped or malformed chunks", async () => {
    const t = fixture();
    const ids = Array.from({ length: 64 }, (_, i) => "switch.link" + i);
    ids.forEach((id) => t.add(id));
    const tooManyRows = Array.from({ length: 1501 }, () => ({ entity_id: ids[16], state: "off", last_changed: from }));
    t.fetcher
      .mockResolvedValueOnce(Response.json([], { status: 500 }))
      .mockResolvedValueOnce(Response.json([[{ entity_id: "light.foreign", attributes: { label: "private diagnostic" } }]]))
      .mockResolvedValueOnce(Response.json([tooManyRows]))
      .mockResolvedValueOnce(new Response("{}", { status: 200, headers: { "content-length": String(512 * 1024 + 1) } }));
    const result = await (await t.get(ids)).json();
    expect(result.ok).toBe(true);
    expect(result.channels).toEqual(ids.map((id, i) => summary(id, "switch", "kitchen", i < 32 ? "unreadable" : "no-data", 0, 0, i >= 32)));
    expect(t.fetcher.mock.calls.map(([url]) => url)).toEqual(
      Array.from({ length: 8 }, (_, i) => "http://mock.test/api" + floorPlanLinkHistoryPath(ids.slice(i * 8, i * 8 + 8), from, until)),
    );
  });

  it.each(["rows", "bytes"] as const)("uses spare reads to recover a capped %s batch after first checking all 38 channels", async (cap) => {
    const t = fixture();
    const activity = Array.from({ length: 6 }, (_, index) => "binary_sensor.active" + index);
    const ids = [...activity, ...Array.from({ length: 32 }, (_, index) => "switch.link" + index)];
    activity.forEach((id, index) => t.add(id, index % 2 ? "presence" : "motion"));
    ids.slice(activity.length).forEach((id) => t.add(id));
    const gets: string[][] = [];
    t.fetcher.mockImplementation(async (url) => {
      const queried = new URL(String(url)).searchParams.get("filter_entity_id")!.split(",");
      gets.push(queried);
      if (gets.length === 1) {
        if (cap === "bytes") return new Response("{}", { status: 200, headers: { "content-length": String(512 * 1024 + 1) } });
        const row = { entity_id: queried[0], state: "off", last_changed: from };
        return Response.json([Array.from({ length: 1501 }, () => row)]);
      }
      return Response.json(queried.map((id) => [{ entity_id: id, state: "off", last_changed: from }]));
    });
    const result = await (await t.get(ids)).json();
    expect(result.channels).toEqual(ids.map((id, index) => summary(id, index < 6 ? (index % 2 ? "presence" : "motion") : "switch", "kitchen", "steady")));
    expect(gets).toHaveLength(7);
    expect(gets.slice(0, 5).flat().sort()).toEqual([...ids].sort());
    expect(gets.slice(0, 5).map((batch) => batch.filter((id) => id.startsWith("binary_sensor.")))).toEqual([
      [activity[0], activity[5]],
      [activity[1]],
      [activity[2]],
      [activity[3]],
      [activity[4]],
    ]);
    expect(gets.slice(5)).toEqual([gets[0].slice(0, 4), gets[0].slice(4)]);
  });

  it("retains completed chunks at the deadline, aborts the held fetch, and never starts another batch", async () => {
    const t = fixture();
    const ids = [...fixtureIds, ...Array.from({ length: 10 }, (_, i) => "switch.late" + i)];
    ids.slice(fixtureIds.length).forEach((id) => t.add(id));
    const held = deferred<AbortSignal>();
    t.fetcher.mockImplementation(async (url, options) => {
      if (String(url).includes("switch.late8")) {
        held.resolve(options!.signal!);
        return new Promise((_resolve, reject) =>
          options!.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }),
        );
      }
      const endpoint = new URL(String(url));
      const reply = handleMockRest(t.raw, "GET", endpoint.pathname + endpoint.search, undefined);
      return Response.json(reply.body, { status: reply.status });
    });
    vi.useFakeTimers();
    try {
      const inFlight = t.get(ids);
      const signal = await held.promise;
      expect((await t.get(ids)).status).toBe(429);
      await vi.advanceTimersByTimeAsync(30_000);
      const result = await (await inFlight).json();
      expect(signal.aborted).toBe(true);
      expect(result.channels[0]).toMatchObject({ status: "changed", changeCount: 3 });
      expect(result.channels.at(-1)).toMatchObject({ status: "unreadable", changeCount: 0 });
      expect(t.fetcher).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a stale registry or a changed Apply guard without returning any summaries", async () => {
    const t = fixture();
    t.guard.mockReturnValueOnce(null).mockReturnValueOnce(() => false);
    expect((await t.get()).status).toBe(409);
    expect(t.read).not.toHaveBeenCalled();
    expect((await t.get()).status).toBe(409);
    t.read.mockResolvedValueOnce({ read: { live: buildHierarchy(t.raw, until), raw: t.raw }, cached: true });
    expect((await t.get()).status).toBe(502);
    expect(t.fetcher).not.toHaveBeenCalled();

    const inProgress = deferred<void>();
    const fetchReply = deferred<Response>();
    let safe = true;
    t.guard.mockReturnValue(() => safe);
    t.fetcher.mockImplementationOnce(() => {
      inProgress.resolve();
      return fetchReply.promise;
    });
    const check = t.get();
    await inProgress.promise;
    safe = false;
    fetchReply.resolve(Response.json([]));
    const res = await check;
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false });
    expect(t.write).not.toHaveBeenCalled();
  });

  it("permits only a canonical fixed week of selected binary, light or switch history", () => {
    const exact = floorPlanLinkHistoryPath(fixtureIds, from, until);
    expect(isFloorPlanLinkHistoryPath(exact)).toBe(true);
    assertRestRequest("GET", exact);
    assertRestRequest(
      "GET",
      floorPlanLinkHistoryPath(
        Array.from({ length: 8 }, (_, i) => "binary_sensor." + "a".repeat(240) + i),
        from,
        until,
      ),
    );
    for (const denied of [
      exact + "&skip_initial_state=false",
      exact + "&filter_entity_id=" + motion,
      exact.replace("significant_changes_only=0", "significant_changes_only=1"),
      floorPlanLinkHistoryPath(fixtureIds, "2026-02-27T00:00:00.001Z", until),
      floorPlanLinkHistoryPath([motion, motion], from, until),
      floorPlanLinkHistoryPath(["sensor.lux"], from, until),
      floorPlanLinkHistoryPath([...fixtureIds, "light.eighth", "light.ninth"], from, until),
    ]) {
      expect(isFloorPlanLinkHistoryPath(denied)).toBe(false);
      expect(() => assertRestRequest("GET", denied)).toThrow();
    }
    expect(() => assertRestRequest("GET", exact, {})).toThrow();
    expect(() => assertRestRequest("POST", exact)).toThrow();
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function historyTime(seconds: number) {
  return new Date(Date.parse(from) + seconds * 1000).toISOString();
}

function recorded(entity_id: string, state: string, seconds: number) {
  return { entity_id, state, last_changed: historyTime(seconds) };
}

function fixtureHistory(t: ReturnType<typeof fixture>, rows: Record<string, unknown[]>) {
  t.fetcher.mockImplementation(async (url) => {
    const ids = new URL(String(url)).searchParams.get("filter_entity_id")!.split(",");
    return Response.json(ids.map((id) => rows[id] ?? []));
  });
}

function summary(
  entityId: string,
  kind: string | null,
  areaId: string | null,
  status: string,
  changeCount = 0,
  knownMs = FLOOR_PLAN_LINK_HISTORY_WINDOW_MS,
  hasGaps = false,
) {
  return { entityId, kind, areaId, status, changeCount, knownMs, hasGaps, currentUnavailable: false };
}
