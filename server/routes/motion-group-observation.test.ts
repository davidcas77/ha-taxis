import { describe, expect, it, vi } from "vitest";
import { buildMockRegistry, handleMockRest, withMotionObservationDemo } from "../../scripts/mock-ha-core.ts";
import type { HaClient } from "../context.ts";
import { motionHistoryPath } from "../ha/motion-history.ts";
import { assertRestRequest, HaRest } from "../ha/rest.ts";
import { readOnlyRest } from "../ha/write-access.ts";
import { buildHierarchy } from "../model/hierarchy.ts";
import { motionGroupObservationRoutes } from "./motion-group-observation.ts";

const now = Date.parse("2026-12-12T10:30:00.000Z");
const group = "binary_sensor.demo_motion_group";
const member = "binary_sensor.demo_entry_motion";
const stairs = "binary_sensor.demo_stairs_motion";
const route = `/health/motion-group-observation/${group}`;
const headers = { "x-taxis-request": "1" };

function fixture() {
  const raw = withMotionObservationDemo(buildMockRegistry(), now);
  const read = vi.fn(async (_fresh: boolean) => ({ read: { raw, live: buildHierarchy(raw, new Date(now).toISOString()) }, cached: false }));
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const parsed = new URL(String(url));
    const { status, body } = handleMockRest(raw, init?.method ?? "GET", parsed.pathname + parsed.search, init?.body);
    return Response.json(body, { status });
  });
  const backgroundReadGuard = vi.fn<() => (() => boolean) | null>(() => () => true);
  const app = motionGroupObservationRoutes({
    clock: () => now,
    ha: {} as HaClient,
    rest: readOnlyRest(new HaRest("http://mock.test/api", "test-token", fetcher)),
    notConfigured: "not configured",
    reader: { read, backgroundReadGuard },
    redact: (value) => value.replaceAll("test_token", "***"),
  });
  const get = (path = route) => app.request(path, { headers });
  return { app, get, raw, read, fetcher, backgroundReadGuard };
}

describe("the motion group history route", () => {
  it("refreshes membership and issues exactly one scoped GET through the read-only REST client", async () => {
    const { get, read, fetcher } = fixture();
    const res = await get();
    expect(res.headers.get("cache-control")).toBe("no-store");
    const result = await res.json();
    expect(result).toMatchObject({
      ok: true,
      from: "2026-12-12T10:00:00.000Z",
      observation: { kind: "observed", examples: [{ kind: "overlap" }, { kind: "solo-followed" }] },
    });
    expect(read).toHaveBeenCalledExactlyOnceWith(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(new URL(String(url)).searchParams.get("filter_entity_id")).toBe([group, member, stairs].join(","));
    expect(init).toMatchObject({ method: "GET", redirect: "error", body: undefined });
    expect(JSON.stringify(result)).not.toMatch(/last_changed|attributes|authorization|test-token/i);
  });

  it("rejects foreign IDs, requests without the guard, duplicates, and windows outside the allowed range", async () => {
    const { app, get, read, fetcher } = fixture();
    expect((await app.request(route)).status).toBe(400);
    expect((await app.request(route, { method: "POST", headers })).status).toBe(404);
    for (const suffix of [
      "?members=binary_sensor.any",
      "?from=&from=",
      "?from=2026-12-11T00:00:00.000Z",
      "?from=2026-12-13T00:00:00.000Z",
      "?from=2026-12-12",
    ]) {
      expect((await get(route + suffix)).status).toBe(400);
    }
    expect((await get(route.replace(group, "binary_sensor.test_token_motion"))).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
    expect((await get(route.replace(group, member))).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("distinguishes a missing member from an unavailable member without opening history", async () => {
    const { get, raw, fetcher } = fixture();
    const rawGroup = raw.states.find(({ entity_id }) => entity_id === group)!;
    rawGroup.attributes!.entity_id = [member, "binary_sensor.missing"];
    raw.states.find(({ entity_id }) => entity_id === member)!.state = "unavailable";
    expect(await (await get()).json()).toMatchObject({
      observation: {
        kind: "current-issues",
        issues: [
          { entityId: member, reason: "unavailable" },
          { entityId: "binary_sensor.missing", reason: "missing" },
        ],
      },
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reads only one window at a time and discards results if Apply starts", async () => {
    const { get, fetcher, backgroundReadGuard } = fixture();
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    fetcher.mockReturnValueOnce(pending);
    const stillCurrent = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    backgroundReadGuard.mockReturnValueOnce(stillCurrent);
    const first = get();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect((await get()).status).toBe(429);
    finish(Response.json([]));
    expect((await first).status).toBe(409);
    expect((await get()).status).toBe(200);
  });

  it("accepts a user-selected start and maps recorder refusal and empty history distinctly", async () => {
    const { get, fetcher } = fixture();
    const from = "2026-12-12T10:24:00.000Z";
    const selected = `${route}?${new URLSearchParams({ from })}`;
    const result = await (await get(selected)).json();
    expect(result).toMatchObject({ from, observation: { kind: "observed", members: [{ detections: 0 }, { detections: 0 }] } });
    fetcher.mockResolvedValueOnce(Response.json({ secret: "recorder details" }, { status: 403 }));
    expect(await (await get()).json()).toMatchObject({ observation: { kind: "history-unavailable" } });
    fetcher.mockResolvedValueOnce(Response.json([]));
    expect(await (await get()).json()).toMatchObject({ observation: { kind: "no-history" } });
  });
});

describe("motion history REST transport", () => {
  const from = "2026-12-12T10:00:00.000Z";
  const until = "2026-12-12T10:30:00.000Z";
  const path = motionHistoryPath([group, member], from, until);

  it("refuses unrestricted, altered, oversized, and write requests", () => {
    expect(() => assertRestRequest("GET", path)).not.toThrow();
    for (const bad of [
      path + "&skip_initial_state",
      "/history/period",
      motionHistoryPath([group, group], from, until),
      motionHistoryPath([group, "person.owner"], from, until),
      motionHistoryPath([group, member], from, "2026-12-12T13:00:00.000Z"),
    ]) {
      expect(() => assertRestRequest("GET", bad)).toThrow(/Refusing/);
    }
    expect(() => assertRestRequest("GET", path, {})).toThrow(/Refusing/);
    expect(() => assertRestRequest("POST", path)).toThrow(/Refusing/);
  });

  it("caps actual response bytes even when no content length is supplied", async () => {
    const fakeFetch: typeof fetch = async () => new Response(" ".repeat(512 * 1024 + 1));
    const rest = new HaRest("http://mock.test/api", "test-token", fakeFetch);
    await expect(rest.request("GET", path)).resolves.toEqual({ status: 413, body: null });
  });
});
