import { describe, expect, it, vi } from "vitest";
import { buildMockRegistry } from "../../scripts/mock-ha-core.ts";
import type { HaClient } from "../context.ts";
import { assertRestRequest, HaRest } from "../ha/rest.ts";
import { roomMotionLightHistoryPath } from "../ha/room-motion-light-history.ts";
import { readOnlyRest } from "../ha/write-access.ts";
import { buildHierarchy } from "../model/hierarchy.ts";
import { roomMotionLightRoutes } from "./room-motion-light.ts";

const motion = "binary_sensor.demo_sensor";
const light = "light.demo_lamp";
const selected = { motion, light, hours: "24" };
const until = "2026-03-06T00:00:00.000Z";
const day = "2026-03-05T00:00:00.000Z";
const week = "2026-02-27T00:00:00.000Z";
const base = "/rooms/kitchen/motion-light-history";
const headers = { "x-taxis-request": "1" };

function fixture() {
  const raw = buildMockRegistry();
  raw.entities.push(
    { entity_id: motion, platform: "demo", area_id: "kitchen", original_device_class: "motion" },
    { entity_id: light, platform: "demo", area_id: "kitchen" },
  );
  raw.states.push({ entity_id: motion, state: "off" }, { entity_id: light, state: "off" });
  const read = vi.fn(async (_force: boolean) => ({ read: { live: buildHierarchy(raw, until), raw }, cached: false }));
  const fetcher = vi.fn<typeof fetch>(async () => Response.json([]));
  let valid = true;
  const guard = vi.fn<() => (() => boolean) | null>(() => () => valid);
  const app = roomMotionLightRoutes({
    clock: () => Date.parse(until) + 5000,
    ha: {} as HaClient,
    rest: readOnlyRest(new HaRest("http://mock.test/api", "example-token", fetcher)),
    reader: { read, backgroundReadGuard: guard },
    redact: (value) => value.replaceAll("secret_fixture", "***"),
  });
  const get = (query: Record<string, string> = selected, path = base) => app.request(path + "?" + new URLSearchParams(query), { headers });
  return {
    app,
    raw,
    read,
    fetcher,
    get,
    guard,
    invalidate: () => {
      valid = false;
    },
  };
}

function ledger(id: string) {
  return [{ entity_id: id, state: "off", last_changed: week, attributes: { private: "excluded" } }];
}

describe("room motion and light comparison route", () => {
  it.each([
    { hours: "24", from: day },
    { hours: "168", from: week },
  ])("uses a single bounded $hours hour recorder GET with an explicit pair", async ({ hours, from }) => {
    const t = fixture();
    t.raw.states.find(({ entity_id }) => entity_id === motion)!.state = "unavailable";
    t.fetcher.mockResolvedValueOnce(Response.json([ledger(motion), ledger(light)]));
    const reply = await t.get({ ...selected, hours });
    expect(reply.status).toBe(200);
    expect(reply.headers.get("cache-control")).toBe("no-store");
    const result = await reply.json();
    expect(result).toMatchObject({ ok: true, from, until, observation: { kind: "observed", currentIssues: ["motion"] } });
    expect(JSON.stringify(result)).not.toMatch(/<redacted>|attributes|excluded|entity_id|example-token/);
    expect(t.read).toHaveBeenCalledExactlyOnceWith(true);
    expect(t.fetcher).toHaveBeenCalledExactlyOnceWith(
      "http://mock.test/api" + roomMotionLightHistoryPath(motion, light, from, until),
      expect.objectContaining({ method: "GET", body: undefined, redirect: "error" }),
    );
  });

  it("rejects unverified inputs without making any recorder read", async () => {
    const t = fixture();
    expect((await t.app.request(base + "?" + new URLSearchParams(selected))).status).toBe(400);
    expect((await t.app.request(base + "?" + new URLSearchParams(selected) + "&motion=" + motion, { headers })).status).toBe(400);
    const invalidQueries: Record<string, string>[] = [
      { hours: "25" },
      { timer: "timer.misc" },
      { motion: light },
      { light: motion },
      { light: "light.secret_fixture" },
    ];
    for (const alternate of invalidQueries) expect((await t.get({ ...selected, ...alternate })).status).toBe(400);
    expect(t.read).not.toHaveBeenCalled();
    const raw = t.raw.entities.find(({ entity_id }) => entity_id === motion)!;
    for (const patch of [
      { area_id: "bedroom" },
      { platform: "group" },
      { platform: "template" },
      { disabled_by: "user" },
      { hidden_by: "integration" },
      { original_device_class: "opening" },
    ]) {
      const original = { ...raw };
      Object.assign(raw, patch);
      expect((await t.get()).status).toBe(404);
      for (const key of Object.keys(patch) as (keyof typeof patch)[]) delete raw[key];
      Object.assign(raw, original);
    }
    // A class the user set counts as it is; Home Assistant reports it in the state.
    const state = t.raw.states.find(({ entity_id }) => entity_id === motion)!;
    raw.device_class = "vibration";
    state.attributes = { ...state.attributes, device_class: "vibration" };
    expect((await t.get()).status).toBe(404);
    expect(t.fetcher).not.toHaveBeenCalled();
  });

  it("reads history for a sensor the user set to motion", async () => {
    const t = fixture();
    Object.assign(
      t.raw.entities.find(({ entity_id }) => entity_id === motion)!,
      { original_device_class: "opening", device_class: "motion" },
    );
    expect((await t.get()).status).toBe(200);
  });

  it("does not read history for a camera’s motion sensor assigned to a room", async () => {
    const t = fixture();
    const response = await t.get(
      { ...selected, motion: "binary_sensor.porch_camera_motion", light: "light.hall_ceiling" },
      "/rooms/hallway/motion-light-history",
    );
    expect(response.status).toBe(404);
    expect(t.read).toHaveBeenCalledExactlyOnceWith(true);
    expect(t.fetcher).not.toHaveBeenCalled();
  });

  it("discards in-flight evidence on Apply and refuses concurrent comparisons", async () => {
    const t = fixture();
    t.guard.mockReturnValueOnce(null);
    expect((await t.get()).status).toBe(409);
    expect(t.read).not.toHaveBeenCalled();
    let release!: (response: Response) => void;
    t.fetcher.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const first = t.get();
    await vi.waitFor(() => expect(t.fetcher).toHaveBeenCalledTimes(1));
    expect((await t.get()).status).toBe(429);
    t.invalidate();
    release(Response.json([ledger(motion), ledger(light)]));
    expect((await first).status).toBe(409);
  });

  it("keeps the transport allowance exact and surfaces incomplete responses", async () => {
    const t = fixture();
    t.fetcher.mockResolvedValueOnce(Response.json([], { status: 206 }));
    expect(await (await t.get()).json()).toMatchObject({ observation: { kind: "history-limited" } });
    const path = roomMotionLightHistoryPath(motion, light, day, until);
    assertRestRequest("GET", path);
    assertRestRequest("GET", roomMotionLightHistoryPath(motion, light, week, until));
    for (const denied of [
      path + "&skip_initial_state=false",
      path + "&end_time=" + until,
      roomMotionLightHistoryPath(light, motion, day, until),
      roomMotionLightHistoryPath(motion, "switch.demo_other", day, until),
      roomMotionLightHistoryPath(motion, light, "2026-03-04T00:00:00.000Z", until),
    ])
      expect(() => assertRestRequest("GET", denied)).toThrow();
    expect(() => assertRestRequest("GET", path, {})).toThrow();
    expect(() => assertRestRequest("POST", path)).toThrow();
  });
});
