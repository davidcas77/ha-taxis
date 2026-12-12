import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AI } from "../../shared/ai.ts";
import { DEFAULT_HEALTH_OPTIONS } from "../../shared/health.ts";
import type { InvestigationVerification } from "../../shared/home-investigation.ts";
import { HOME_OBSERVER_INTERVAL_MS } from "../../shared/home-observer.ts";
import type { AiAnswer, AiCall, BackgroundAiResult } from "../ai/service.ts";
import type { Read } from "../ha/reader.ts";
import { buildHierarchy, type RawRegistry } from "../model/hierarchy.ts";
import type { Snapshot } from "../references/snapshot.ts";
import { settingsStore } from "../settings.ts";
import { homeInvestigation } from "./home-investigation.ts";
import { homeObserverRoutes } from "./home-observer.ts";
import { homeInvestigationEvidence, investigationChoice, investigationPlan, type InvestigationEvidence } from "./investigation-evidence.ts";
import type { ActiveTraceTarget } from "./investigation-trace.ts";
import { reportFromRead } from "./read-report.ts";

const stores: DatabaseSync[] = [];
const now = "2026-12-12T10:00:00.000Z";
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  for (const db of stores.splice(0)) db.close();
});

const id = {
  west: "binary_sensor.private_west",
  east: "binary_sensor.private_east",
  group: "binary_sensor.private_group",
  upperGroup: "binary_sensor.private_upper_group",
  alarm: "automation.private_alarm",
  direct: "automation.private_direct",
};

function fixture(available = true) {
  const db = new DatabaseSync(":memory:");
  stores.push(db);
  db.exec(
    "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE setting_revisions (path TEXT PRIMARY KEY, revision INTEGER NOT NULL);",
  );
  const settings = settingsStore(db);
  settings.saveAi({ ...DEFAULT_AI, enabled: true, models: { ...DEFAULT_AI.models, strong: "claude-sonnet-5-5" } });
  settings.saveAiKey("anthropic", "synthetic-credential-only");
  const raw: RawRegistry = {
    config: { location_name: "Hidden house location" },
    floors: [],
    areas: [
      { area_id: "west", name: "Hidden west room" },
      { area_id: "east", name: "Hidden east room" },
    ],
    labels: [],
    devices: [],
    integrations: [{ entry_id: "entry-private", domain: "mqtt", title: "Hidden bridge", state: "setup_retry" }],
    entities: [
      { entity_id: id.west, config_entry_id: "entry-private", area_id: "west", platform: "mqtt" },
      { entity_id: id.east, config_entry_id: "entry-private", area_id: "east", platform: "mqtt" },
      { entity_id: id.group, platform: "group", area_id: "west" },
      { entity_id: id.upperGroup, platform: "group", area_id: "east" },
      { entity_id: id.alarm, area_id: "east", platform: "automation" },
      { entity_id: id.direct, area_id: "west", platform: "automation" },
    ],
    states: [
      { entity_id: id.west, state: "unavailable", last_changed: "2026-12-10T09:00:00.000Z" },
      { entity_id: id.east, state: "unavailable", last_changed: "2026-12-10T09:00:00.000Z" },
      { entity_id: id.group, state: "off", attributes: { entity_id: [id.west] } },
      { entity_id: id.upperGroup, state: "off", attributes: { entity_id: [id.group] } },
      { entity_id: id.alarm, state: "on", attributes: { id: "local-1" } },
      { entity_id: id.direct, state: "on", attributes: { id: "local-2" } },
    ],
  };
  const snapshot: Snapshot = {
    takenAt: Date.parse(now),
    names: new Map(),
    entryOf: new Map(),
    entryNames: new Map(),
    notes: [],
    items: [
      {
        kind: "automation",
        id: "local-1",
        entityId: id.alarm,
        name: "Hidden alarm",
        urlPath: null,
        editable: true,
        yaml: false,
        config: {
          alias: "Hidden alarm",
          description: "Never send this private config",
          triggers: [{ trigger: "state", entity_id: id.upperGroup }],
        },
      },
      {
        kind: "automation",
        id: "local-2",
        entityId: id.direct,
        name: "Hidden direct",
        urlPath: null,
        editable: true,
        yaml: false,
        config: { conditions: [{ condition: "state", entity_id: id.east, state: "on" }] },
      },
    ],
  };
  const clock = Date.now;
  const read = () => {
    const source = { raw, live: buildHierarchy(raw, new Date(clock()).toISOString()) };
    const report = reportFromRead({ clock, settings, changes: { list: () => [] } }, source, DEFAULT_HEALTH_OPTIONS, "reporting");
    return { read: source, report };
  };
  const evidence = () => {
    const source = read();
    return homeInvestigationEvidence(source.read.live, source.report, snapshot, raw.integrations !== undefined);
  };
  const answer = (text: string): BackgroundAiResult => ({
    status: "complete",
    answer: {
      text,
      costUsd: 0.001,
      toolCalls: [],
      stop: "end",
      model: "fake",
      provider: "anthropic",
      tier: "strong",
      usage: { input: 20, output: 5 },
    } satisfies AiAnswer,
  });
  const completeBackground = vi.fn(async (_call: AiCall, onStart: () => void) => {
    onStart();
    return answer('{"case":0,"path":1}');
  });
  const peek = vi.fn(evidence);
  const verify = vi.fn(async (_input: Read, target: ActiveTraceTarget, _valid: () => boolean): Promise<InvestigationVerification> => ({
    kind: "retained",
    automation: target.automation,
    startedAt: "2026-12-11T09:00:00.000Z",
    observation: "condition-blocked",
  }));
  const job = homeInvestigation({
    db,
    available,
    clock,
    settings,
    ai: { completeBackground },
    read: async (source, report) => homeInvestigationEvidence(source.live, report, snapshot, raw.integrations !== undefined),
    peek,
    verify,
  });
  let version = 0;
  const app = homeObserverRoutes({
    db,
    available,
    clock,
    readGuard: () => {
      const readVersion = version;
      return () => readVersion === version;
    },
    read: async () => read(),
    investigation: job,
  });
  const save = (path: string, value: unknown) => app.request(path, { method: "PUT", body: JSON.stringify(value) });
  return {
    db,
    settings,
    raw,
    snapshot,
    evidence,
    peek,
    verify,
    completeBackground,
    answer,
    invalidated: () => {
      version += 1;
    },
    monitor: (enabled = true) => save("/settings/home-observer", { enabled }),
    mode: (mode: string) => save("/settings/home-investigation", { mode }),
    trace: (verifyRetainedTrace: unknown) => save("/settings/home-investigation", { verifyRetainedTrace }),
    settingsResponse: async () => (await app.request("/settings/home-investigation")).json(),
    status: async () => (await app.request("/health/home-investigation")).json(),
    tick: (ms = HOME_OBSERVER_INTERVAL_MS) => vi.advanceTimersByTimeAsync(ms),
  };
}

describe("hourly Home investigation", () => {
  it("opts into local trace checks separately, reads only the selected automation and keeps a single hourly slot", async () => {
    const t = fixture();
    expect(await t.settingsResponse()).toMatchObject({ verifyRetainedTrace: false });
    expect((await t.trace(true)).status).toBe(409);
    expect((await t.trace("yes")).status).toBe(400);
    await t.mode("local");
    expect((await t.trace(true)).status).toBe(409);
    await t.monitor();
    await t.tick(1000);
    expect(await t.status()).toMatchObject({ verification: null });
    expect(t.verify).not.toHaveBeenCalled();
    await t.trace(true);
    await t.tick(1000);
    expect(t.verify.mock.calls[0][1]).toMatchObject({ automation: { id: id.alarm }, itemId: "local-1", input: id.upperGroup, role: "trigger" });
    expect(await t.status()).toMatchObject({ status: "local", verification: { kind: "retained", startedAt: "2026-12-11T09:00:00.000Z" } });
    await t.mode("local");
    await t.tick(1000);
    expect(t.verify).toHaveBeenCalledTimes(1);
    await t.tick();
    expect(t.verify).toHaveBeenCalledTimes(2);
    expect(t.completeBackground).not.toHaveBeenCalled();
    const stored = JSON.stringify(t.db.prepare("SELECT value FROM settings WHERE key LIKE 'home-investigation%'").all());
    expect(stored).not.toMatch(/2026-12-11|condition-blocked|local-1|private_alarm/);
    await t.trace(false);
    expect(await t.status()).toMatchObject({ verification: null });
  });

  it("checks the validated AI plan and its cached path without new AI calls or trace data going to AI", async () => {
    const t = fixture();
    await t.monitor();
    await t.mode("ai");
    await t.trace(true);
    await t.tick(1000);
    expect(await t.status()).toMatchObject({ status: "prepared", verification: { automation: { id: id.direct } } });
    expect(t.verify.mock.calls[0][1]).toMatchObject({ automation: { id: id.direct }, input: id.east, role: "condition" });
    await t.tick();
    expect(await t.status()).toMatchObject({ status: "prepared", cached: true, verification: { automation: { id: id.direct } } });
    expect(t.verify).toHaveBeenCalledTimes(2);
    expect(t.completeBackground).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(t.completeBackground.mock.calls)).not.toMatch(/local-2|2026-12-11|condition-blocked|private_direct/);
    t.db.prepare("INSERT INTO setting_revisions VALUES (?, ?)").run("/api/settings/ai", 1);
    expect(await t.status()).toMatchObject({ status: "consent", verification: null });
    await t.trace(false);
    await t.trace(true);
    expect(await t.settingsResponse()).toMatchObject({ needsConsent: true });
  });

  it.each(["monitor pause", "investigation pause", "Apply", "changed selected rule identity", "expired read"])(
    "discards work in flight after %s",
    async (change) => {
      const t = fixture();
      let finish!: () => void;
      let stillCurrent!: () => boolean;
      t.verify.mockImplementationOnce(async (_input, target, valid) => {
        stillCurrent = valid;
        return await new Promise((resolve) => {
          finish = () => resolve({ kind: "no-runs", automation: target.automation });
        });
      });
      await t.monitor();
      await t.mode("local");
      await t.trace(true);
      await t.tick(1000);
      expect(t.verify).toHaveBeenCalledTimes(1);
      expect(stillCurrent()).toBe(true);
      if (change === "monitor pause") await t.monitor(false);
      if (change === "investigation pause") await t.mode("paused");
      if (change === "Apply") t.invalidated();
      if (change === "changed selected rule identity") t.snapshot.items[0].id = "different-local-1";
      if (change === "expired read") await t.tick(5 * 60_000 + 1);
      expect(stillCurrent()).toBe(false);
      finish();
      await t.tick(0);
      expect(await t.status()).toMatchObject({ verification: null });
    },
  );

  it("reports disabled or ambiguous configured links without querying a trace", async () => {
    const t = fixture();
    t.raw.states.find(({ entity_id }) => entity_id === id.alarm)!.state = "off";
    t.snapshot.items.splice(1);
    t.raw.states.find(({ entity_id }) => entity_id === id.direct)!.state = "off";
    await t.monitor();
    await t.mode("local");
    await t.trace(true);
    await t.tick(1000);
    expect(await t.status()).toMatchObject({ verification: { kind: "disabled", automation: { id: id.alarm } } });
    expect(t.verify).not.toHaveBeenCalled();
    const both = fixture();
    both.snapshot.items[1].config = { trigger: [{ platform: "state", entity_id: id.east }] };
    await both.monitor();
    await both.mode("local");
    await both.trace(true);
    await both.tick(1000);
    expect(await both.status()).toMatchObject({ verification: { kind: "ambiguous" } });
    expect(both.verify).not.toHaveBeenCalled();
  });

  it("only starts on the supervised monitor and produces a local plan without an AI key", async () => {
    const dev = fixture(false);
    expect((await dev.mode("local")).status).toBe(409);
    const t = fixture();
    t.settings.saveAiKey("anthropic", null);
    expect((await t.mode("ai")).status).toBe(409);
    await t.monitor();
    await t.tick(1000);
    expect(await t.status()).toMatchObject({ status: "paused", plan: null });
    await t.mode("local");
    await t.tick(1000);
    expect(await t.status()).toMatchObject({
      status: "local",
      plan: {
        title: "Check Hidden bridge first",
        counts: { rooms: 2, inputs: 2, groups: 2, automations: 2 },
        steps: [
          { action: "restore-integration" },
          { action: "check-reporting", target: { id: id.west } },
          { action: "check-group-state", target: { id: id.upperGroup } },
          { action: "check-trigger", target: { id: id.alarm } },
        ],
      },
    });
    expect(t.completeBackground).not.toHaveBeenCalled();
  });

  it("lets the AI select a distinct checked path, keeps private data local, and reuses a plan with identical evidence", async () => {
    const t = fixture();
    await t.monitor();
    await t.mode("ai");
    await t.tick(1000);
    const first = await t.status();
    expect(first).toMatchObject({
      status: "prepared",
      cached: false,
      plan: {
        steps: [
          { action: "restore-integration" },
          { action: "check-reporting", target: { id: id.east } },
          { action: "check-condition", target: { id: id.direct } },
        ],
      },
    });
    expect(t.completeBackground).toHaveBeenCalledTimes(1);
    const providerData = JSON.stringify(t.completeBackground.mock.calls[0][0]);
    expect(providerData).toContain("check-condition");
    expect(providerData).not.toMatch(/hidden|private|entry-private|binary_sensor|local-1|mqtt|synthetic-credential/i);
    await t.tick();
    expect(await t.status()).toMatchObject({ status: "prepared", cached: true, aiAt: first.aiAt });
    expect(t.completeBackground).toHaveBeenCalledTimes(1);
    const backgroundRows = t.db.prepare("SELECT value FROM settings WHERE key LIKE 'home-investigation%'").all();
    expect(JSON.stringify(backgroundRows)).not.toMatch(/hidden|private|binary_sensor|local-1|synthetic-credential/i);
  });

  it("withholds partial and stale results and cools down on changed evidence", async () => {
    const t = fixture();
    await t.monitor();
    await t.mode("ai");
    await t.tick(1000);
    expect(await t.status()).toMatchObject({ status: "prepared" });
    t.raw.states[0].state = "on";
    t.raw.states[2].attributes = { entity_id: [id.east] };
    expect(await t.status()).toMatchObject({ status: "stale", plan: null });
    await t.tick();
    expect(await t.status()).toMatchObject({ status: "cooldown", aiAt: null, plan: { counts: { inputs: 1 } } });
    t.snapshot.items[0].config = null;
    await t.tick();
    expect(await t.status()).toMatchObject({ status: "partial", plan: null });
    expect(t.completeBackground).toHaveBeenCalledTimes(1);
  });

  it("invalidates an in-flight reply on pause and demands fresh permission after monitor or AI settings changes", async () => {
    const t = fixture();
    let finish!: (result: BackgroundAiResult) => void;
    t.completeBackground.mockImplementationOnce(async (_call, onStart) => {
      onStart();
      return await new Promise((resolve) => {
        finish = resolve;
      });
    });
    await t.monitor();
    await t.mode("ai");
    await t.tick(1000);
    expect(await t.status()).toMatchObject({ status: "checking" });
    await t.monitor(false);
    finish(t.answer('{"case":0,"path":0}'));
    await t.tick(1000);
    expect(await t.status()).toMatchObject({ status: "monitor-paused", plan: null });
    await t.monitor();
    await t.tick();
    expect(await t.status()).toMatchObject({ status: "consent", plan: {} });
    await t.mode("ai");
    t.db.prepare("INSERT INTO setting_revisions VALUES (?, ?)").run("/api/settings/ai", 1);
    expect(await t.settingsResponse()).toMatchObject({ needsConsent: true });
    await t.tick();
    expect(await t.status()).toMatchObject({ status: "consent" });
    expect(t.completeBackground).toHaveBeenCalledTimes(1);
  });

  it("accepts only validated indexes and reuses the local plan when the provider reply includes free text", async () => {
    const t = fixture();
    const evidence = t.evidence() as InvestigationEvidence;
    for (const invalid of ['{"case":0,"path":99}', '{"case":0,"path":1,"why":"private"}', '{"case":-1,"path":0}', "[0,1]"]) {
      expect(investigationChoice(invalid, evidence)).toBeNull();
    }
    expect(investigationPlan(evidence)?.counts.automations).toBe(2);
    t.completeBackground.mockImplementationOnce(async (_call, onStart) => {
      onStart();
      return t.answer('{"case":0,"path":0,"why":"Never show this model text"}');
    });
    await t.monitor();
    await t.mode("ai");
    await t.tick(1000);
    const result = await t.status();
    expect(result).toMatchObject({ status: "unavailable", aiAt: null, plan: { title: "Check Hidden bridge first" } });
    expect(JSON.stringify(result)).not.toContain("Never show");
    t.invalidated();
    expect(await t.status()).toMatchObject({ status: "stale", plan: null });
  });

  it("omits disabled trigger branches and sends nothing when the shared evidence pair has changed", async () => {
    const t = fixture();
    t.snapshot.items[0].config = { triggers: [{ trigger: "state", entity_id: id.upperGroup, enabled: false }] };
    const local = t.evidence();
    expect(local?.prompt).not.toContain("check-trigger");
    expect(local?.candidates[0].plan.counts.automations).toBe(1);

    t.raw.states[2].attributes = { entity_id: [id.east] };
    t.peek.mockReturnValueOnce(null);
    await t.monitor();
    await t.mode("ai");
    await t.tick(1000);
    expect(await t.status()).toMatchObject({ status: "stale", plan: null });
    expect(t.completeBackground).not.toHaveBeenCalled();
  });
});
