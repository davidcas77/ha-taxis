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
