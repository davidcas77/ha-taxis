import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AI } from "../../shared/ai.ts";
import { DEFAULT_HEALTH_OPTIONS, type HealthFinding, type HealthReport } from "../../shared/health.ts";
import { buildHierarchy } from "../model/hierarchy.ts";
import { settingsStore } from "../settings.ts";
import { homeAnalysisRoutes } from "./home-analysis.ts";
import type { AiAnswer, AiCall, BackgroundAiResult } from "./service.ts";

const stores: DatabaseSync[] = [];
afterEach(() => {
  for (const db of stores.splice(0)) db.close();
});

function fixture() {
  const db = new DatabaseSync(":memory:");
  stores.push(db);
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const settings = settingsStore(db);
  const model = "priced-model";
  const config = {
    ...DEFAULT_AI,
    enabled: true,
    provider: "openai-compatible" as const,
    models: { ...DEFAULT_AI.models, strong: model },
    prices: { [model]: { inputPerMTok: 3, outputPerMTok: 10 } },
  };
  settings.saveAi(config);
  settings.saveAiKey("openai-compatible", "synthetic-credential");
  const finding = (entity: string): HealthFinding => ({
    id: `references:${entity}`,
    check: "references",
    severity: "error",
    entity,
    title: "Private title",
    detail: "Private household instructions",
  });
  const result: AiAnswer = {
    tier: "strong",
    provider: config.provider,
    model,
    text: "[1,0]",
    stop: "end",
    toolCalls: [],
    costUsd: 0.001,
    usage: { input: 400, output: 12 },
  };
  const initialTime = Date.parse("2026-12-12T10:00:00.000Z");
  let time = initialTime;
  const complete = vi.fn(async (_call: AiCall, onStart: () => void): Promise<BackgroundAiResult> => {
    onStart();
    return { status: "complete", answer: result };
  });
  const spentThisMonth = vi.fn(() => 0);
  const h = buildHierarchy(
    {
      config: { location_name: "Private home name" },
      floors: [],
      areas: [],
      devices: [],
      entities: [],
      labels: [],
      states: [],
    },
    new Date(time).toISOString(),
  );
  const report: HealthReport = {
    findings: [finding("binary_sensor.davids_gate"), finding("light.bedside")],
    readAt: new Date(time).toISOString(),
    generatedAt: new Date(time).toISOString(),
    options: DEFAULT_HEALTH_OPTIONS,
    notes: ["Private coverage details"],
    checked: { entities: 2, automations: 0, scripts: 0, scenes: 0, dashboards: 0, unreadable: 1 },
    counts: { error: 2, warning: 0, info: 0 },
    byCheck: {} as HealthReport["byCheck"],
  };
  const read = vi.fn(async () => ({ report, h }));
  const deps = { db, settings, ai: { completeBackground: complete }, aiLedger: { spentThisMonth }, clock: () => time };
  let app = homeAnalysisRoutes(deps, read);
  const req = async (path: string, method: string, body?: unknown) => (await app.request(path, { method, body: JSON.stringify(body) })).json();
  return {
    result,
    report,
    read,
    complete,
    spentThisMonth,
    settings,
    config,
    enable: (enabled = true) => req("/settings/home-analysis", "PUT", { enabled }),
    analyze: (readAt = report.readAt) => req("/ai/home-analysis", "POST", { readAt, options: report.options }),
    advance: (delta: number) => {
      time += delta;
      report.readAt = new Date(time).toISOString();
    },
    changeEvidence: () => report.findings.push(finding("light.third_case")),
    restart: () => {
      app = homeAnalysisRoutes(deps, read);
    },
  };
}

describe("automatic home analysis", () => {
  it("does not read or call a provider before opt-in", async () => {
    const t = fixture();
    expect(await t.analyze()).toMatchObject({ status: "off" });
    expect(t.read).not.toHaveBeenCalled();
    expect(t.complete).not.toHaveBeenCalled();
  });

  it("sends only anonymous counts and a bounded case list after opt-in", async () => {
    const t = fixture();
    await t.enable();
    expect(await t.analyze()).toMatchObject({ status: "ranked", order: [1, 0], cached: false, rankedAt: t.report.readAt });
    expect(t.complete).toHaveBeenCalledTimes(1);
    const [call] = t.complete.mock.calls[0];
    expect(call.tools).toBeUndefined();
    expect(call.maxOutputTokens).toBeLessThanOrEqual(512);
    expect(JSON.parse(call.messages[0].content)).toEqual({
      incompleteCoverage: true,
      cases: [
        { index: 0, check: "references", severity: "error", findings: 1, rooms: 0, helpers: 0 },
        { index: 1, check: "references", severity: "error", findings: 1, rooms: 0, helpers: 0 },
      ],
    });
    expect(JSON.stringify(call)).not.toMatch(/davids_gate|bedside|Private/);
    t.restart();
    expect(await t.analyze()).toMatchObject({ status: "ranked", cached: true, order: [1, 0] });
    t.changeEvidence();
    expect(await t.analyze()).toMatchObject({ status: "limited" });
    expect(t.complete).toHaveBeenCalledTimes(1);
  });

  it("uses local priorities with a stale report, disabled AI, unknown price or insufficient budget", async () => {
    const t = fixture();
    await t.enable();
    expect(await t.analyze("2026-12-12T09:00:00.000Z")).toMatchObject({ status: "stale" });
    t.settings.saveAi({ ...t.config, enabled: false });
    expect(await t.analyze()).toMatchObject({ status: "setup" });
    t.settings.saveAi({ ...t.config, prices: {} });
    expect(await t.analyze()).toMatchObject({ status: "unpriced" });
    t.settings.saveAi(t.config);
    t.spentThisMonth.mockReturnValue(t.config.monthlyCapUsd - 0.001);
    expect(await t.analyze()).toMatchObject({ status: "cap" });
    expect(t.complete).not.toHaveBeenCalled();
  });

  it("rejects malformed or fabricated indexes, and does not resend unchanged evidence", async () => {
    const t = fixture();
    await t.enable();
    t.result.text = "[1,2]";
    expect(await t.analyze()).toMatchObject({ status: "unavailable" });
    t.advance(24 * 60 * 60 * 1000 + 1);
    expect(await t.analyze()).toMatchObject({ status: "unchanged" });
    expect(t.complete).toHaveBeenCalledTimes(1);
    t.changeEvidence();
    t.result.text = "[2,1,0]";
    expect(await t.analyze()).toMatchObject({ status: "ranked", order: [2, 1, 0] });
    await t.enable(false);
    expect(await t.analyze()).toMatchObject({ status: "off" });
    expect(t.complete).toHaveBeenCalledTimes(2);
  });

  it("uses local order when another AI call is running or its usage is unknown", async () => {
    const t = fixture();
    await t.enable();
    t.complete.mockResolvedValueOnce({ status: "busy" }).mockResolvedValueOnce({ status: "budget" });
    expect(await t.analyze()).toMatchObject({ status: "limited" });
    expect(await t.analyze()).toMatchObject({ status: "cap" });
    expect(await t.analyze()).toMatchObject({ status: "ranked" });
  });

  it("discards a response if ranking was paused while the provider was working", async () => {
    const t = fixture();
    await t.enable();
    let finish!: (value: BackgroundAiResult) => void;
    let announce!: () => void;
    const started = new Promise<void>((resolve) => {
      announce = resolve;
    });
    t.complete.mockImplementationOnce(async (_call, onStart) => {
      onStart();
      return new Promise((resolve) => {
        finish = resolve;
        announce();
      });
    });
    const pending = t.analyze();
    await started;
    await t.enable(false);
    await t.enable(true);
    finish({ status: "complete", answer: t.result });
    expect(await pending).toMatchObject({ status: "off" });
    expect(await t.analyze()).toMatchObject({ status: "unchanged" });
  });
});
