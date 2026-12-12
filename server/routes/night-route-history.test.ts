import { describe, expect, it, vi } from "vitest";
import type { NightRouteReviewRequest } from "../../shared/night-route-review.ts";
import type { HaClient } from "../context.ts";
import { assertRestRequest, HaRest } from "../ha/rest.ts";
import { nightRouteHistoryPath } from "../ha/night-route-history.ts";
import { readOnlyRest } from "../ha/write-access.ts";
import { buildHierarchy, type RawRegistry } from "../model/hierarchy.ts";
import { nightRouteHistoryRoutes } from "./night-route-history.ts";

const endpoint = "/floor-plan/night-route-history";
const headers = { "x-taxis-request": "1" };
const until = "2026-03-06T00:00:00.000Z";
const from = "2026-03-05T00:00:00.000Z";
const weekFrom = "2026-02-27T00:00:00.000Z";
const clock = Date.parse(until) + 5_000;
const route: NightRouteReviewRequest = {
  from: "entry",
  to: "study",
  contact: "binary_sensor.entry_contact",
  motion: "binary_sensor.study_motion",
  illuminance: "sensor.study_lux",
  strip: "light.study_strip",
  main: "switch.study_main",
  pause: "input_boolean.study_pause",
};
const input = { ...route, hours: "24", windowSeconds: "20", luxThreshold: "20", contactInverted: "false" };

function setup() {
  const raw: RawRegistry = { config: {}, floors: [], areas: [], devices: [], entities: [], labels: [], states: [] };
  raw.areas.push({ area_id: "entry", name: "Entry" }, { area_id: "study", name: "Study" }, { area_id: "unrelated", name: "Other" });
  const add = (id: string, area: string | null, platform: string, state: string, deviceClass?: string) => {
    raw.entities.push({ entity_id: id, area_id: area, platform, original_device_class: deviceClass });
    raw.states.push({
      entity_id: id,
      state,
      last_changed: new Date(clock).toISOString(),
      attributes: deviceClass === "illuminance" ? { unit_of_measurement: "lx" } : {},
    });
  };
  add(route.contact, "entry", "demo", "off", "door");
  add(route.motion, "study", "demo", "off", "motion");
  add(route.illuminance, "study", "demo", "6", "illuminance");
  add(route.strip, "study", "demo", "off");
  add(route.main, "study", "demo", "off");
  add(route.pause, null, "input_boolean", "off");
  // HA commonly exposes the standard sun as a state-only entity.
  raw.states.push({ entity_id: "sun.sun", state: "below_horizon" });
  const read = vi.fn(async (_force: boolean) => ({ read: { raw, live: buildHierarchy(raw, new Date(clock).toISOString()) }, cached: false }));
  const backgroundReadGuard = vi.fn<() => (() => boolean) | null>(() => () => true);
  const fetcher = vi.fn<typeof fetch>(async () => Response.json([]));
  const app = nightRouteHistoryRoutes({
    ha: {} as HaClient,
    rest: readOnlyRest(new HaRest("http://mock.test/api", "test-token", fetcher)),
    clock: () => clock,
    reader: { read, backgroundReadGuard },
    redact: (value) => value.replaceAll("test_secret", "***"),
  });
  const get = (selected: Record<string, string> = input) => app.request(endpoint + "?" + new URLSearchParams(selected), { headers });
  return { app, raw, get, read, backgroundReadGuard, fetcher };
}
const row = (id: string, state: string, at: string) => ({ entity_id: id, state, last_changed: at, last_updated: at, attributes: { private: "test_secret" } });

describe("recorded night-route endpoint", () => {
  it("reads selected entities and the exact sun signal in a single GET, preserves known history when the current readings are stale, and sends no raw states", async () => {
    const { get, read, fetcher, raw } = setup();
    raw.states.find(({ entity_id }) => entity_id === route.main)!.state = "unknown";
    fetcher.mockResolvedValueOnce(
      Response.json([
        [row(route.contact, "off", from), row(route.contact, "on", "2026-03-05T14:00:00.000Z")],
        [row(route.motion, "off", from), row(route.motion, "on", "2026-03-05T14:00:05.000Z")],
      ]),
    );
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toMatchObject({
      ok: true,
      from,
      until,
      observation: {
        kind: "observed",
        currentIssues: ["illuminance", "main"],
        motionEntries: 1,
        entry: { recent: 1 },
        missingSignals: ["illuminance", "strip", "main", "pause", "sun"],
      },
    });
    expect(JSON.stringify(body)).not.toMatch(/last_changed|attributes|authorization|test_secret|binary_sensor|sun\.sun/i);
    expect(read).toHaveBeenCalledExactlyOnceWith(true);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      "http://mock.test/api" + nightRouteHistoryPath(route, from, until),
      expect.objectContaining({ method: "GET", redirect: "error", body: undefined }),
    );
    expect((await (await get({ ...input, hours: "168", contactInverted: "true" })).json()).from).toBe(weekFrom);
    expect(fetcher).toHaveBeenLastCalledWith(
      "http://mock.test/api" + nightRouteHistoryPath(route, weekFrom, until),
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("requires exact selection, unique query keys, method and request header", async () => {
    const { app, get, read, fetcher } = setup();
    for (const bad of [
      { hours: "8" },
      { hours: "024" },
      { windowSeconds: "19" },
      { luxThreshold: "20.0" },
      { contactInverted: "1" },
      { motion: route.contact },
      { main: route.strip },
      { main: "button.study_main" },
      { from: route.to },
      { from: "\nentry" },
      { from: "test_secret" },
      { strip: "light.test_secret" },
      { illuminance: "" },
      { pause: "input_boolean.invalid%3F" },
      { signal: "sun.sun" },
    ])
      expect((await get({ ...input, ...bad } as Record<string, string>)).status).toBe(400);
    const url = endpoint + "?" + new URLSearchParams(input);
    expect((await app.request(url)).status).toBe(400);
    expect((await app.request(url + "&hours=24", { headers })).status).toBe(400);
    expect((await app.request(url, { method: "POST", headers })).status).toBe(404);
    expect(read).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fails closed on absent, hidden, disabled, diverted or incorrectly classed selected entities before reading history", async () => {
    const missingArea = setup();
    expect((await missingArea.get({ ...input, to: "removed" })).status).toBe(404);
    expect(missingArea.fetcher).not.toHaveBeenCalled();
    for (const update of [
      { hidden_by: "user" },
      { disabled_by: "user" },
      { area_id: "unrelated" },
      { original_device_class: "occupancy" },
      { platform: "template" },
      { device_id: "disabled_device" },
    ]) {
      const { get, raw, fetcher } = setup();
      raw.devices.push({ id: "disabled_device", disabled_by: "user" });
      Object.assign(
        raw.entities.find(({ entity_id }) => entity_id === route.motion)!,
        update,
      );
      expect((await get()).status).toBe(404);
      expect(fetcher).not.toHaveBeenCalled();
    }
    for (const device_class of ["window", "garage_door"]) {
      const { get, raw, fetcher } = setup();
      raw.entities.find(({ entity_id }) => entity_id === route.contact)!.device_class = device_class;
      expect((await get()).status).toBe(404);
      expect(fetcher).not.toHaveBeenCalled();
    }
    const { get, raw, fetcher } = setup();
    raw.states = raw.states.filter(({ entity_id }) => entity_id !== "sun.sun");
    expect((await get()).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses stale inventory and discards results when Apply begins before or during a recorder read", async () => {
    const { get, read, backgroundReadGuard, fetcher } = setup();
    backgroundReadGuard.mockReturnValueOnce(null).mockReturnValueOnce(() => false);
    expect((await get()).status).toBe(409);
    expect(read).not.toHaveBeenCalled();
    expect((await get()).status).toBe(409);
    expect(fetcher).not.toHaveBeenCalled();
    read.mockResolvedValueOnce({ ...(await read(true)), cached: true });
    expect((await get()).status).toBe(502);
    expect(fetcher).not.toHaveBeenCalled();
    const guard = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    backgroundReadGuard.mockReturnValueOnce(guard);
    expect((await get()).status).toBe(409);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("permits only one on-demand query at a time and preserves an HTTP or byte cap as incomplete", async () => {
    const { get, fetcher } = setup();
    let complete!: (value: Response) => void;
    let markStarted!: () => void;
    const pending = new Promise<Response>((resolve) => {
      complete = resolve;
    });
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    fetcher.mockImplementationOnce(() => {
      markStarted();
      return pending;
    });
    const response = get();
    await started;
    expect((await get()).status).toBe(429);
    complete(Response.json([], { status: 206 }));
    expect(await (await response).json()).toMatchObject({ observation: { kind: "history-limited" } });
    fetcher.mockResolvedValueOnce(new Response("[]", { headers: { "content-length": "524289" } }));
    expect(await (await get()).json()).toMatchObject({ observation: { kind: "history-limited" } });
    fetcher.mockResolvedValueOnce(Response.json({ secret: "test_secret" }, { status: 500 }));
    expect(await (await get()).json()).toMatchObject({ observation: { kind: "history-unavailable" } });
  });
});

describe("night-route recorder allowlist", () => {
  it("allows only canonical, domain-ordered, distinct seven-entity reads ending within the two fixed spans", () => {
    const path = nightRouteHistoryPath(route, from, until);
    expect(() => assertRestRequest("GET", path)).not.toThrow();
    expect(() => assertRestRequest("GET", nightRouteHistoryPath(route, weekFrom, until))).not.toThrow();
    for (const invalid of [
      path + "&no_attributes=1",
      path + "&end_time=duplicated",
      path.replace("sun.sun", "sun.other"),
      path.replace("sun.sun", "sun.sun%2Clight.extra"),
      path.replace("significant_changes_only=0", "minimal_response=1"),
      nightRouteHistoryPath({ ...route, strip: route.main }, from, until),
      nightRouteHistoryPath({ ...route, main: route.strip }, from, until),
      nightRouteHistoryPath({ ...route, motion: route.contact }, from, until),
      nightRouteHistoryPath(route, "2026-03-05T23:59:00.000Z", until),
      nightRouteHistoryPath(route, from, "2026-03-06T00:00:00Z"),
    ])
      expect(() => assertRestRequest("GET", invalid)).toThrow(/isn't an allowed/);
    expect(() => assertRestRequest("POST", path)).toThrow(/isn't an allowed/);
    expect(() => assertRestRequest("GET", path, {})).toThrow(/isn't an allowed/);
  });
});
