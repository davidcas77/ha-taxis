import { describe, expect, it, vi } from "vitest";

import { assertReadCommand, assertWriteCommand } from "../ha/socket.ts";
import { floorPlanRoutes } from "./floor-plan.ts";

describe("NeonPlan read-only provider", () => {
  it("uses only the v4.1.2 reads and returns minimal uncached data", async () => {
    const command = vi
      .fn()
      .mockResolvedValueOnce({
        plans: [{ id: "main", name: null, revision: 3, adminOnly: "strip this" }],
        trash: [{ id: "private" }],
      })
      .mockResolvedValueOnce({
        building: { version: 1, image: "strip this", floors: [{ id: "f1", name: "Sample", rooms: [], images: ["strip this"] }] },
        revision: 3,
        plan: "main",
        version: "4.1.2",
        unexpected: "strip this",
      });
    const app = floorPlanRoutes({ ha: { command, write: vi.fn() } });
    const list = await app.request("/floor-plan/plans");
    expect(list.headers.get("cache-control")).toBe("no-store");
    await expect(list.json()).resolves.toEqual({ ok: true, plans: [{ id: "main", name: null, revision: 3 }] });
    const building = await app.request("/floor-plan/plans/main");
    expect(building.headers.get("cache-control")).toBe("no-store");
    await expect(building.json()).resolves.toEqual({
      ok: true,
      snapshot: {
        id: "main",
        version: "4.1.2",
        plan: {
          revision: "3",
          exportedAt: null,
          floors: [{ id: "f1", name: "Sample", haFloorId: null, rooms: [], walls: [], openings: [], objects: [] }],
        },
      },
    });
    expect(command.mock.calls).toEqual([["neonplan3d/plans/list"], ["neonplan3d/building/get", { plan: "main" }]]);
  });

  it("reads v4.2.0 with room and device links and strips unconsumed plan metadata", async () => {
    const building = {
      version: 1,
      floors: [
        {
          id: "f1",
          name: "Sample",
          roof_color: "#bbbbbb",
          rooms: [
            {
              id: "r1",
              name: "Sample room",
              area_id: "sample_room",
              points: [
                [0, 0],
                [4, 0],
                [4, 5],
              ],
              floor_color: "#aaaaaa",
            },
          ],
          placements: [{ entity_id: "binary_sensor.demo_motion", x: 2, z: 1, private_note: "omit" }],
          openings: [
            {
              id: "window1",
              room_id: "r1",
              type: "window",
              edge: 1,
              offset: 0.25,
              width: 1,
              contact: "binary_sensor.demo_window",
              blind_comment: "omit",
            },
          ],
        },
      ],
    };
    const command = vi
      .fn()
      .mockResolvedValueOnce({ building, revision: 3, plan: "main", version: "4.2.0" })
      .mockResolvedValueOnce({ building, revision: 3, plan: "main", version: "5.0.0" });
    const write = vi.fn();
    const app = floorPlanRoutes({ ha: { command, write } });
    const response = await app.request("/floor-plan/plans/main");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      ok: true,
      snapshot: {
        id: "main",
        version: "4.2.0",
        plan: {
          revision: "3",
          exportedAt: null,
          floors: [
            {
              id: "f1",
              name: "Sample",
              haFloorId: null,
              rooms: [
                {
                  id: "r1",
                  name: "Sample room",
                  areaId: "sample_room",
                  points: [
                    [0, 0],
                    [4, 0],
                    [4, 5],
                  ],
                  wallHeights: [],
                },
              ],
              walls: [],
              openings: [
                {
                  id: "window1",
                  roomId: "r1",
                  wallId: null,
                  kind: "Window",
                  edge: 1,
                  offset: 0.25,
                  width: 1,
                  signals: [{ kind: "Contact", entityId: "binary_sensor.demo_window" }],
                },
              ],
              objects: [
                { id: "placement:0", name: "binary_sensor.demo_motion", point: [2, 1], fixture: false, strip: false, entityId: "binary_sensor.demo_motion" },
              ],
            },
          ],
        },
      },
    });
    expect((await app.request("/floor-plan/plans/main")).status).toBe(502);
    expect(command.mock.calls).toEqual([
      ["neonplan3d/building/get", { plan: "main" }],
      ["neonplan3d/building/get", { plan: "main" }],
    ]);
    expect(write).not.toHaveBeenCalled();
  });

  it("reads v4.3.2 and strips the furniture field it added", async () => {
    const building = { version: 1, floors: [{ id: "f1", name: "Sample", rooms: [], furniture: [{ id: "s1", type: "sofa", x: 1, z: 1, uncut: true }] }] };
    const command = vi.fn().mockResolvedValue({ building, revision: 3, plan: "main", version: "4.3.2" });
    const response = await floorPlanRoutes({ ha: { command, write: vi.fn() } }).request("/floor-plan/plans/main");
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(JSON.parse(body).snapshot.version).toBe("4.3.2");
    expect(body).not.toContain("uncut");
  });

  it.each([
    ["4.1.2", 200],
    ["4.1.10", 200],
    ["4.2.0", 200],
    ["4.2.1", 200],
    ["4.3.2", 200],
    ["4.10.0", 200],
    ["4.1.1", 502],
    ["4.0.9", 502],
    ["3.9.9", 502],
    ["5.0.0", 502],
    ["9.0.0", 502],
    ["4.3", 502],
    ["v4.3.2", 502],
    ["4.3.2-beta", 502],
    [4.3, 502],
    [undefined, 502],
  ])("answers version %s with %i", async (version, status) => {
    const command = vi.fn().mockResolvedValue({ building: { version: 1, floors: [] }, revision: 3, plan: "main", version });
    const response = await floorPlanRoutes({ ha: { command, write: vi.fn() } }).request("/floor-plan/plans/main");
    expect(response.status).toBe(status);
  });

  it("rejects malformed, mislabeled and unreachable plans without exposing remote errors", async () => {
    const command = vi
      .fn()
      .mockResolvedValueOnce({ revision: 3, plan: "another", version: "4.1.2" })
      .mockResolvedValueOnce({ revision: 3, plan: "main", version: "9.0.0" })
      .mockResolvedValueOnce({ revision: 3, plan: "main", version: "4.1.2", building: { version: 1, floors: "invalid" } })
      .mockRejectedValueOnce(new Error("private diagnostic"));
    const app = floorPlanRoutes({ ha: { command, write: vi.fn() } });
    expect((await app.request("/floor-plan/plans/main?extra=x")).status).toBe(400);
    expect((await app.request("/floor-plan/plans/%2Fprivate")).status).toBe(400);
    expect(command).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) expect((await app.request("/floor-plan/plans/main")).status).toBe(502);
    const unavailable = await app.request("/floor-plan/plans");
    expect(unavailable.status).toBe(502);
    expect(await unavailable.text()).not.toContain("private diagnostic");
  });

  it("restricts the socket payloads and blocks all NeonPlan writes and export commands", () => {
    expect(() => assertReadCommand("neonplan3d/plans/list")).not.toThrow();
    expect(() => assertReadCommand("neonplan3d/building/get", { plan: "floor_1" })).not.toThrow();
    expect(() => assertReadCommand("neonplan3d/plans/list", { plan: "main" })).toThrow();
    expect(() => assertReadCommand("neonplan3d/building/get")).toThrow();
    expect(() => assertReadCommand("neonplan3d/building/get", { plan: "../main" })).toThrow();
    expect(() => assertReadCommand("neonplan3d/building/get", { plan: "main", edit: true })).toThrow();
    expect(() => assertReadCommand("neonplan3d/backup/export")).toThrow();
    expect(() => assertReadCommand("neonplan3d/building/subscribe")).toThrow();
    expect(() => assertWriteCommand("neonplan3d/building/save")).toThrow();
  });

  it("returns bounded sourced rule relationships and validates entity fields before sending any command", async () => {
    const command = vi.fn().mockResolvedValue({ automation: ["automation.rule"], script: ["script.private"], device: ["ignored"] });
    const app = floorPlanRoutes({ ha: { command, write: vi.fn() } });
    const path = "/floor-plan/night-route-rules?contact=binary_sensor.contact&strip=light.strip";
    expect((await app.request(`${path}&strip=light.another`)).status).toBe(400);
    expect((await app.request(`${path}&motion=light.other`)).status).toBe(400);
    expect(command).not.toHaveBeenCalled();
    const response = await app.request(path);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      ok: true,
      rules: [{ id: "automation.rule", relatedTo: ["binary_sensor.contact", "light.strip"] }],
      truncated: false,
    });
    expect(command.mock.calls).toEqual([
      ["search/related", { item_type: "entity", item_id: "binary_sensor.contact" }],
      ["search/related", { item_type: "entity", item_id: "light.strip" }],
    ]);
  });
});
