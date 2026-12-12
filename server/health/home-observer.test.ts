import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_HEALTH_OPTIONS, type HealthFinding, type HealthReport } from "../../shared/health.ts";
import { HOME_OBSERVER_INTERVAL_MS } from "../../shared/home-observer.ts";
import { homeObserverRoutes } from "./home-observer.ts";

const stores: DatabaseSync[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-12T10:00:00.000Z"));
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  for (const db of stores.splice(0)) db.close();
});

const finding = (id: string, check: HealthFinding["check"] = "groups"): HealthFinding => ({
  id,
  check,
  severity: "warning",
  title: "Household name",
  detail: "A private member",
  entity: "sensor.private",
});

function fixture(available = true) {
  const db = new DatabaseSync(":memory:");
  stores.push(db);
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const findings = [finding("groups:one")];
  const report = (): HealthReport => ({
    findings,
    readAt: new Date(Date.now()).toISOString(),
    generatedAt: new Date(Date.now()).toISOString(),
    options: DEFAULT_HEALTH_OPTIONS,
    counts: { error: 0, warning: 0, info: 0 },
    checked: { entities: 3, automations: 0, scripts: 0, scenes: 0, dashboards: 0, unreadable: 0 },
    notes: [],
    byCheck: {} as HealthReport["byCheck"],
  });
  const read = vi.fn(async () => report());
  const guard = vi.fn(() => true);
  let busy = false;
  const app = homeObserverRoutes({ db, available, clock: Date.now, readGuard: () => (busy ? null : guard), read });
  return {
    db,
    read,
    guard,
    report,
    findings,
    setBusy: (value: boolean) => {
      busy = value;
    },
    status: async () => (await app.request("/health/home-observer")).json(),
    toggle: (enabled: boolean) => app.request("/settings/home-observer", { method: "PUT", body: JSON.stringify({ enabled }) }),
    tick: (ms = HOME_OBSERVER_INTERVAL_MS) => vi.advanceTimersByTimeAsync(ms),
  };
}

describe("Local Home monitor", () => {
  it("starts off and only runs on a supervised host after opt-in", async () => {
    const unavailable = fixture(false);
    const available = fixture();
    expect((await unavailable.toggle(true)).status).toBe(409);
    await available.tick(2 * HOME_OBSERVER_INTERVAL_MS);
    expect(unavailable.read).not.toHaveBeenCalled();
    expect(available.read).not.toHaveBeenCalled();
    expect((await available.toggle(true)).ok).toBe(true);
    await available.tick(1000);
    expect(available.read).toHaveBeenCalledTimes(1);
    expect(await available.status()).toMatchObject({
      enabled: true,
      running: false,
      failed: false,
      snapshot: { caseCount: 1, comparison: "baseline", changes: [] },
    });
  });

  it("compares changed affected inputs and cases without retaining names or raw evidence", async () => {
    const t = fixture();
    await t.toggle(true);
    await t.tick(1000);
    t.findings[0] = { ...t.findings[0], entities: ["binary_sensor.private"], severity: "error" };
    t.findings.push(finding("unavailable:new", "unavailable"), finding("references:not-in-scope", "references"));
    await t.tick();
    expect(await t.status()).toMatchObject({
      failed: false,
      snapshot: {
        caseCount: 2,
        comparison: "comparable",
        changes: [
          { check: "groups", detected: 0, cleared: 0, escalated: 1, inputsChanged: 1 },
          { check: "unavailable", detected: 1, cleared: 0, escalated: 0, inputsChanged: 0 },
        ],
      },
    });
    t.findings.shift();
    await t.tick();
    expect(await t.status()).toMatchObject({
      snapshot: {
        changes: [
          { check: "groups", cleared: 1 },
          { check: "unavailable", detected: 0 },
        ],
      },
    });
    expect(JSON.stringify(t.db.prepare("SELECT value FROM settings").all())).not.toMatch(/Household|private|groups:one/);
  });

  it("waits while applying and retains the last check on failure", async () => {
    const t = fixture();
    t.setBusy(true);
    await t.toggle(true);
    await t.tick(1000);
    expect(t.read).not.toHaveBeenCalled();
    t.setBusy(false);
    await t.tick(60_000);
    const first = await t.status();
    expect(t.read).toHaveBeenCalledTimes(1);
    t.read.mockRejectedValue(new Error("credentials must not escape"));
    await t.tick(3 * HOME_OBSERVER_INTERVAL_MS);
    expect(await t.status()).toMatchObject({ failed: true, stale: true, snapshot: first.snapshot });
    expect(JSON.stringify(await t.status())).not.toContain("credentials");
  });

  it("ignores an in-flight result after pause and does not schedule again", async () => {
    const t = fixture();
    let finish!: (report: HealthReport) => void;
    t.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await t.toggle(true);
    await t.tick(1000);
    expect(await t.status()).toMatchObject({ enabled: true, running: true });
    await t.toggle(false);
    finish(t.report());
    await t.tick(2 * HOME_OBSERVER_INTERVAL_MS);
    expect(await t.status()).toMatchObject({ enabled: false, running: false, snapshot: null });
    expect(t.read).toHaveBeenCalledTimes(1);
  });
});
