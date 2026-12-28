import { describe, expect, it, vi } from "vitest";
import { buildMockRegistry, handleMockRest, withMotionObservationDemo } from "../../scripts/mock-ha-core.ts";
import type { HaClient } from "../context.ts";
import { assertRestRequest, HaRest } from "../ha/rest.ts";
import { roomWalkthroughHistoryPath } from "../ha/room-walkthrough-history.ts";
import { readOnlyRest } from "../ha/write-access.ts";
import { buildHierarchy } from "../model/hierarchy.ts";
import { roomWalkthroughRoutes } from "./room-walkthrough.ts";

const motion = "binary_sensor.kitchen_motion";
const presence = "binary_sensor.kitchen_presence";
const contact = "binary_sensor.demo_kitchen_window";
const lux = "sensor.kitchen_illuminance";
const main = "light.kitchen_main";
const cabinet = "light.kitchen_under_cabinet";
const from = "2026-03-05T23:50:00.000Z";
const until = "2026-03-06T00:00:00.000Z";
const base = "/rooms/kitchen/walkthrough-history";
const headers = { "x-taxis-request": "1" };
const ids = [lux, motion, presence, main, cabinet, contact];

function fixture() {
  const raw = withMotionObservationDemo(buildMockRegistry(), Date.parse(until) - 7_200_000);
  const read = vi.fn(async (_force: boolean) => ({ read: { live: buildHierarchy(raw, until), raw }, cached: false }));
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    const path = new URL(String(url));
    const reply = handleMockRest(raw, "GET", path.pathname + path.search, undefined);
    return Response.json(reply.body, { status: reply.status });
  });
  const guard = vi.fn<() => (() => boolean) | null>(() => () => true);
  const command = vi.fn();
  const write = vi.fn();
  const app = roomWalkthroughRoutes({
    clock: () => Date.parse(until) + 5000,
    ha: { command, write } as HaClient,
    rest: readOnlyRest(new HaRest("http://mock.test/api", "example-token", fetcher)),
    reader: { read, backgroundReadGuard: guard },
    redact: (value) => value.replaceAll("secret_fixture", "***"),
  });
  const path = (selection: string[] = ids, route = base) => route + "?" + new URLSearchParams({ entities: selection.join(",") });
  const get = (selection = ids, route = base) => app.request(path(selection, route), { headers });
  return { app, raw, read, guard, fetcher, get, path, command, write };
}

describe("room walk-through route", () => {
  it("uses one explicit 10-minute Recorder read and returns typed evidence even after the demo starts", async () => {
    const t = fixture();
    const reply = await t.get();
    expect(reply.status).toBe(200);
    expect(reply.headers.get("cache-control")).toBe("no-store");
    const result = await reply.json();
    expect(result).toMatchObject({
      ok: true,
      from,
      until,
      observation: {
        kind: "observed",
        channels: [
          {
            entityId: lux,
            kind: "illuminance",
            status: "changed",
            totalChanges: 2,
            changes: [
              { at: "2026-03-05T23:59:40.000Z", from: 36, to: 44 },
              { at: "2026-03-05T23:58:45.000Z", from: 72, to: 36 },
            ],
          },
          { entityId: motion, kind: "motion", status: "changed", totalChanges: 2 },
          { entityId: presence, kind: "presence", status: "no-change", hasGaps: false },
          { entityId: main, kind: "light", status: "no-change", hasGaps: true, knownMs: 560_000 },
          { entityId: cabinet, kind: "light", status: "no-reliable-history", knownMs: 0 },
          { entityId: contact, kind: "contact", status: "changed", totalChanges: 2 },
        ],
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/attributes|example-token|entity_id|private detail/);
    expect(t.read).toHaveBeenCalledExactlyOnceWith(true);
    expect(t.fetcher).toHaveBeenCalledExactlyOnceWith(
      "http://mock.test/api" + roomWalkthroughHistoryPath(ids, from, until),
      expect.objectContaining({ method: "GET", body: undefined, redirect: "error" }),
    );
    expect(t.command).not.toHaveBeenCalled();
    expect(t.write).not.toHaveBeenCalled();

    const unexpectedFixture = handleMockRest(t.raw, "GET", "/api" + roomWalkthroughHistoryPath(ids, "2026-03-05T00:00:00.000Z", until), undefined);
    expect(unexpectedFixture).toEqual({ status: 200, body: [] });
  });

  it("rejects malformed or added parameters, duplicate or unbounded channels and non-GET before registry or Recorder", async () => {
    const t = fixture();
    expect((await t.app.request(t.path())).status).toBe(400);
    expect((await t.app.request(t.path(), { headers, method: "HEAD" })).status).toBe(400);
    expect((await t.app.request(t.path(), { headers, method: "POST" })).status).toBe(404);
    for (const extra of ["&entities=light.extra", "&plan=private", "&from=" + from]) {
      expect((await t.app.request(t.path() + extra, { headers })).status).toBe(400);
    }
    for (const selection of [[], [motion, motion], ["camera.porch"], ["light.secret_fixture"], Array.from({ length: 9 }, (_, i) => "light.test" + i)]) {
      expect((await t.get(selection)).status).toBe(400);
    }
    expect(t.read).not.toHaveBeenCalled();
    expect(t.fetcher).not.toHaveBeenCalled();
  });

  it("checks room membership, actual current registry role and individual channels", async () => {
    const t = fixture();
    for (const [id, route] of [
      [motion, "/rooms/bedroom/walkthrough-history"],
      [motion, "/rooms/no_room/walkthrough-history"],
      ["binary_sensor.kitchen_any_motion", base],
      ["sensor.kitchen_lights_power", base],
      ["light.downstairs", "/rooms/living_room/walkthrough-history"],
      ["binary_sensor.porch_camera_motion", "/rooms/hallway/walkthrough-history"],
      ["binary_sensor.missing", base],
    ])
      expect((await t.get([id], route)).status).toBe(404);

    const entity = t.raw.entities.find(({ entity_id }) => entity_id === motion)!;
    for (const patch of [{ platform: "group" }, { disabled_by: "user" }, { hidden_by: "integration" }, { entity_category: "diagnostic" }]) {
      const original = { ...entity };
      Object.assign(entity, patch);
      expect((await t.get([motion])).status).toBe(404);
      for (const key of Object.keys(patch) as (keyof typeof patch)[]) delete entity[key];
      Object.assign(entity, original);
    }
    const state = t.raw.states.find(({ entity_id }) => entity_id === motion)!;
    // A class the user set counts as it is; Home Assistant reports it in the state.
    const reported = state.attributes;
    entity.device_class = "vibration";
    state.attributes = { ...reported, device_class: "vibration" };
    expect((await t.get([motion])).status).toBe(404);
    delete entity.device_class;
    state.attributes = { ...reported, restored: true };
    expect((await t.get([motion])).status).toBe(404);
    expect(t.fetcher).not.toHaveBeenCalled();
  });

  it("discards checks after Apply starts, rejects cached reads and makes only one request at a time", async () => {
    const t = fixture();
    t.guard.mockReturnValueOnce(null).mockReturnValueOnce(() => false);
    expect((await t.get()).status).toBe(409);
    expect(t.read).not.toHaveBeenCalled();
    expect((await t.get()).status).toBe(409);
    t.read.mockResolvedValueOnce({ read: { live: buildHierarchy(t.raw, until), raw: t.raw }, cached: true });
    expect((await t.get()).status).toBe(502);
    expect(t.fetcher).not.toHaveBeenCalled();

    let valid = true;
    t.guard.mockReturnValue(() => valid);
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
    valid = false;
    release(Response.json([]));
    expect((await first).status).toBe(409);
  });

  it("allows only the intended Recorder path and separates unavailable and capped history", async () => {
    const t = fixture();
    t.fetcher
      .mockResolvedValueOnce(Response.json([], { status: 206 }))
      .mockResolvedValueOnce(Response.json({ message: "private diagnostic" }, { status: 500 }));
    expect(await (await t.get()).json()).toMatchObject({ observation: { kind: "history-limited" } });
    expect(await (await t.get()).json()).toMatchObject({ observation: { kind: "history-unavailable" } });
    const path = roomWalkthroughHistoryPath(ids, from, until);
    assertRestRequest("GET", path);
    assertRestRequest(
      "GET",
      roomWalkthroughHistoryPath(
        Array.from({ length: 8 }, (_, i) => "light." + "a".repeat(248) + i),
        from,
        until,
      ),
    );
    for (const denied of [
      path + "&skip_initial_state=false",
      path + "&filter_entity_id=" + motion,
      path.replace("significant_changes_only=0", "significant_changes_only=1"),
      roomWalkthroughHistoryPath(ids, "2026-03-05T23:49:59.999Z", until),
      roomWalkthroughHistoryPath([motion, motion], from, until),
      roomWalkthroughHistoryPath(["switch.uncertain"], from, until),
    ])
      expect(() => assertRestRequest("GET", denied)).toThrow();
    expect(() => assertRestRequest("GET", path, {})).toThrow();
    expect(() => assertRestRequest("POST", path)).toThrow();
  });
});
