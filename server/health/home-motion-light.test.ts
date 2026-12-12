import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMockRegistry } from "../../scripts/mock-ha-core.ts";
import { DEFAULT_HEALTH_OPTIONS, type HealthReport } from "../../shared/health.ts";
import { HOME_OBSERVER_INTERVAL_MS as hour } from "../../shared/home-observer.ts";
import type { RestClient } from "../context.ts";
import { buildHierarchy } from "../model/hierarchy.ts";
import { homeMotionLight } from "./home-motion-light.ts";
import { homeObserverRoutes } from "./home-observer.ts";

const stores: DatabaseSync[] = [];
const start = Date.parse("2026-03-06T10:00:00Z");
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  for (const db of stores.splice(0)) db.close();
});

function fixture(available = true) {
  const db = new DatabaseSync(":memory:");
  stores.push(db);
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const raw = buildMockRegistry();
  const camera = raw.entities.find(({ entity_id }) => entity_id === "camera.porch")!;
  const cameraMotion = raw.entities.find(({ entity_id }) => entity_id === "binary_sensor.porch_camera_motion")!;
  raw.entities = [
    camera,
    { ...cameraMotion, entity_id: "binary_sensor.demo_0_camera", area_id: "kitchen" },
    { entity_id: "binary_sensor.demo_a", area_id: "kitchen", platform: "demo", original_device_class: "motion" },
    { entity_id: "binary_sensor.demo_b", area_id: "study", platform: "demo", original_device_class: "motion" },
    { entity_id: "binary_sensor.demo_helper", area_id: "kitchen", platform: "template", original_device_class: "motion" },
    { entity_id: "light.demo_a1", area_id: "kitchen", platform: "demo" },
    { entity_id: "light.demo_a2", area_id: "kitchen", platform: "demo" },
    { entity_id: "light.demo_b", area_id: "study", platform: "demo" },
    { entity_id: "light.demo_offline", area_id: "study", platform: "demo" },
  ];
  raw.states = raw.entities.map(({ entity_id }) => ({ entity_id, state: entity_id === "light.demo_offline" ? "unavailable" : "off" }));
  let inventory = buildHierarchy(raw, new Date().toISOString());
  let applyVersion = 0;
  let applying = false;
  const refresh = () => {
    inventory = buildHierarchy(raw, new Date().toISOString());
  };
  const request = vi.fn<RestClient["request"]>(async (_method, path) => {
    const url = new URL("http://mock.test" + path);
    const from = Date.parse(decodeURIComponent(url.pathname.split("/").at(-1)!));
    const [motion, light] = url.searchParams.get("filter_entity_id")!.split(",");
    const row = (entity_id: string, state: string, seconds: number) => ({
      entity_id,
      state,
      last_changed: new Date(from + seconds * 1000).toISOString(),
      attributes: { private: "excluded" },
    });
    const detector = [row(motion, "off", 0)];
    if (light === "light.demo_a1") {
      for (let at = 100; at < 400; at += 50) detector.push(row(motion, "on", at), row(motion, "off", at + 1));
    }
    return { status: 200, body: [detector, [row(light, "off", 0)]] };
  });
  const reader = vi.fn(async () => {
    refresh();
    const report: HealthReport = {
      findings: [],
      readAt: inventory.fetchedAt,
      generatedAt: inventory.fetchedAt,
      notes: [],
      options: DEFAULT_HEALTH_OPTIONS,
      counts: { error: 0, warning: 0, info: 0 },
      checked: { entities: 9, automations: 0, scripts: 0, scenes: 0, dashboards: 0, unreadable: 0 },
      byCheck: {} as HealthReport["byCheck"],
    };
    return { report, read: { live: inventory, raw } };
  });
  const motionLight = homeMotionLight({
    available,
    db,
    clock: Date.now,
    rest: { request },
    redact: String,
    currentHierarchy: () => (applying ? null : inventory),
  });
  const app = homeObserverRoutes({
    available,
    db,
    clock: Date.now,
    read: reader,
    motionLight,
    readGuard: () => {
      if (applying) return null;
      const version = applyVersion;
      return () => version === applyVersion && !applying;
    },
  });
  const set = (key: string, enabled: boolean) => app.request("/settings/" + key, { method: "PUT", body: JSON.stringify({ enabled }) });
  const status = async () => (await app.request("/health/home-motion-light")).json();
  const tick = (ms = hour) => vi.advanceTimersByTimeAsync(ms);
  return {
    db,
    request,
    reader,
    set,
    status,
    tick,
    raw,
    refresh,
    applying: (active: boolean) => {
      if (active) applyVersion++;
      applying = active;
    },
  };
}

describe("supervised Home motion and light monitor", () => {
  it("defaults off, requires independent opt-in and performs bounded fair rotation without persisting samples", async () => {
    const t = fixture();
    expect(await t.status()).toMatchObject({ enabled: false, monitorEnabled: false, snapshot: null, finding: null });
    await t.set("home-observer", true);
    await t.tick(1000);
    expect(t.reader).toHaveBeenCalledTimes(1);
    expect(t.request).not.toHaveBeenCalled();
    await t.set("home-motion-light", true);
    await t.tick();
    expect(t.request).toHaveBeenCalledTimes(1);
    expect(await t.status()).toMatchObject({
      enabled: true,
      monitorEnabled: true,
      finding: { areaId: "kitchen", observation: { motionCadence: { starts: 6 }, cadence: null, duration: null } },
      snapshot: {
        areaId: "kitchen",
        light: "light.demo_a1",
        rotation: { eligibleRooms: 2, eligiblePairs: 3, roomPosition: 1, pairPosition: 1, pairsInRoom: 2 },
      },
    });
    expect(t.request.mock.calls[0][0]).toBe("GET");
    expect(t.request.mock.calls[0][1]).toContain("binary_sensor.demo_a%2Clight.demo_a1");
    const original = (await t.status()).finding;
    await t.tick();
    expect(t.request).toHaveBeenCalledTimes(2);
    expect(await t.status()).toMatchObject({ snapshot: { areaId: "study", light: "light.demo_b" }, finding: original });
    await t.tick();
    expect(t.request).toHaveBeenCalledTimes(3);
    expect(await t.status()).toMatchObject({ snapshot: { areaId: "kitchen", light: "light.demo_a2", rotation: { pairPosition: 2 } }, finding: original });
    expect(t.db.prepare("SELECT value FROM settings WHERE key = 'home-motion-light'").get()).toEqual({ value: "true" });
    expect(JSON.stringify(t.db.prepare("SELECT value FROM settings").all())).not.toMatch(/demo_a1|demo_a2|demo_b|excluded/);
    const entity = t.raw.entities.find(({ entity_id }) => entity_id === "light.demo_a1")!;
    entity.hidden_by = "user";
    t.refresh();
    expect(await t.status()).toMatchObject({ finding: null, snapshot: { areaId: "kitchen", light: "light.demo_a2" } });
    vi.setSystemTime(Date.now() + 3 * hour);
    expect(await t.status()).toMatchObject({ snapshot: null });
  });

  it("discards paused or Apply-crossing results with no extra reads on immediate resume", async () => {
    const t = fixture();
    let finish!: (value: { status: number; body: unknown }) => void;
    t.request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await t.set("home-motion-light", true);
    await t.tick();
    expect(t.request).not.toHaveBeenCalled();
    await t.set("home-observer", true);
    await t.tick(1000);
    expect(await t.status()).toMatchObject({ running: true, snapshot: null });
    await t.set("home-observer", false);
    finish({ status: 200, body: [] });
    await t.tick(0);
    expect(await t.status()).toMatchObject({ enabled: true, monitorEnabled: false, running: false, finding: null, snapshot: null, lastAttemptAt: null });
    await t.set("home-observer", true);
    await t.tick(1000);
    expect(t.request).toHaveBeenCalledTimes(1);
    t.request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await t.tick();
    expect(t.request).toHaveBeenCalledTimes(2);
    t.applying(true);
    t.applying(false);
    finish({ status: 200, body: [] });
    await t.tick(0);
    expect(await t.status()).toMatchObject({ running: false, finding: null, snapshot: null });
    await t.set("home-motion-light", false);
    expect(await t.status()).toMatchObject({ enabled: false, monitorEnabled: true, snapshot: null, lastAttemptAt: null });
  });

  it("keeps background comparison unavailable outside supervised mode", async () => {
    const t = fixture(false);
    expect((await t.set("home-motion-light", true)).status).toBe(409);
    expect((await t.set("home-observer", true)).status).toBe(409);
    await t.tick(3 * hour);
    expect(t.request).not.toHaveBeenCalled();
    expect(await t.status()).toMatchObject({ available: false, enabled: false });
  });
});
