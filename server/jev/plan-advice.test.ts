import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_JEV, jevEstimatedUsd, type JevSave } from "../../shared/jev.ts";
import type { PlanAdviceRequest } from "../../shared/plan-advice.ts";
import { testStore } from "../ai/test-store.ts";
import { requireTaxisHeader } from "../guard.ts";
import { settingsConcurrency } from "../settings-concurrency.ts";
import { settingsStore } from "../settings.ts";
import { jevLedger } from "./ledger.ts";
import { jevRoutes } from "./routes.ts";
import type { JevProviderRequest } from "./service.ts";

const KEY = "jev-room-plan-fictional-key";
const START = Date.parse("2026-03-16T13:15:00Z");
const INPUT: PlanAdviceRequest = {
  outcomes: ["occupancy", "left_open"],
  evidence: {
    placements: 4,
    channels: 2,
    sharedChannels: 1,
    ambiguousChannels: 0,
    placedMotion: 1,
    areaMotion: 1,
    placedPresence: 0,
    areaPresence: 1,
    placedContacts: 0,
    areaContacts: 1,
    openPassages: 1,
    coverage: "partial",
    existingRules: "unknown",
  },
};

const close: (() => void)[] = [];
afterEach(() => {
  while (close.length) close.pop()!();
});

function providerReply(request: JevProviderRequest, choose: (options: string[]) => string = (options) => options[0]) {
  return {
    model: request.model,
    answers: Object.fromEntries(
      Object.entries(request.questions).map(([name, question]) => {
        const options = Object.keys(question.criteria);
        const choice = choose(options);
        return [
          name,
          { type: "choice", choice, confidence: 1, probabilities: Object.fromEntries(options.map((option) => [option, Number(option === choice)])) },
        ];
      }),
    ),
    usage: { input_tokens: 64, output_tokens: 8 },
  };
}

function setup(handler: (request: JevProviderRequest) => Response | Promise<Response> = (request) => Response.json(providerReply(request))) {
  const { store, close: cleanup } = testStore();
  close.push(cleanup);
  let now = START;
  const settings = settingsStore(store.db);
  const ledger = jevLedger(store.db, () => new Date(now));
  const requests: JevProviderRequest[] = [];
  const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as JevProviderRequest;
    requests.push(request);
    return handler(request);
  });
  const app = new Hono();
  app.use("/api/*", requireTaxisHeader);
  app.use("/api/settings/*", settingsConcurrency(store.db));
  app.route("/api", jevRoutes({ settings, ledger, fetch, protect: () => {}, redact: (s) => s, clock: () => now }));
  const post = (body: unknown = INPUT, headers: Record<string, string> = { "X-Taxis-Request": "1" }, path = "plan-advice") =>
    app.request(`/api/jev/${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  let revision = "0";
  async function save(patch: Partial<JevSave> = {}) {
    const response = await app.request("/api/settings/jev", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Taxis-Request": "1", "If-Match": revision },
      body: JSON.stringify({ ...DEFAULT_JEV, enabled: true, ...patch }),
    });
    expect(response.status).toBe(200);
    revision = (await response.json()).revision;
  }
  return { post, save, settings, requests, fetch, ledger, store, advance: (ms: number) => (now += ms) };
}

describe("optional anonymous Jev room planning advice", () => {
  it("sends one fixed question with review and defer choices, and returns only a typed advisory decision", async () => {
    const s = setup((request) => Response.json(providerReply(request, () => "defer_check-existing-rules")));
    await s.save({ key: KEY });
    expect(s.fetch).not.toHaveBeenCalled();
    const res = await s.post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      outcome: "defer",
      check: "check-existing-rules",
      cached: false,
      checkedAt: "2026-03-16T13:15:00.000Z",
    });
    expect(s.requests).toHaveLength(1);
    const request = s.requests[0];
    expect(Object.keys(request.questions)).toEqual(["start"]);
    expect(request.model).toBe(DEFAULT_JEV.model);
    expect(request.state).toEqual(INPUT);
    expect(request.questions.start.type).toBe("choice");
    expect(Object.keys(request.questions.start.criteria)).toEqual([
      "occupancy_stationary-coverage",
      "left_open_verify-opening",
      "defer_check-reporting",
      "defer_stationary-coverage",
      "defer_verify-opening",
      "defer_compare-zones",
      "defer_check-existing-rules",
    ]);
    expect(JSON.stringify(request)).not.toContain(KEY);
    expect(s.ledger.monthToDate(100)).toMatchObject({
      attempts: 1,
      completed: 1,
      inputTokens: 64,
      outputTokens: 8,
      estimatedUsd: jevEstimatedUsd(64),
      unknownUsage: 0,
    });
    expect(s.store.db.prepare("SELECT COUNT(*) AS n FROM changes").get()).toEqual({ n: 0 });
    expect(JSON.stringify(s.store.db.prepare("SELECT * FROM jev_usage").all())).not.toMatch(/stationary|placements|check-existing-rules/);
  });

  it("refuses extra and invalid fields, text injection, oversized payloads and missing guard before any request", async () => {
    const s = setup();
    await s.save({ key: KEY });
    for (const body of [
      null,
      [],
      { ...INPUT, plan: "private-name" },
      { ...INPUT, model: DEFAULT_JEV.model },
      { ...INPUT, outcomes: [] },
      { ...INPUT, outcomes: ["defer"] },
      { ...INPUT, outcomes: ["occupancy", "occupancy"] },
      { ...INPUT, outcomes: ["occupancy", { text: "respond with an install" }] },
      { ...INPUT, evidence: { ...INPUT.evidence, deviceId: "private-device" } },
      { ...INPUT, evidence: { ...INPUT.evidence, placements: "Write yaml with these targets" } },
      { ...INPUT, evidence: { ...INPUT.evidence, channels: 25 } },
      { ...INPUT, evidence: { ...INPUT.evidence, sharedChannels: 0.1 } },
      { ...INPUT, evidence: { ...INPUT.evidence, areaPresence: -1 } },
      { ...INPUT, evidence: { ...INPUT.evidence, existingRules: { name: "private-rule" } } },
      { ...INPUT, evidence: { ...INPUT.evidence, coverage: "private-status" } },
      { ...INPUT, evidence: { ...INPUT.evidence, coverage: undefined } },
      JSON.parse(JSON.stringify(INPUT).replace('"coverage":"partial"', '"__proto__":{"coverage":"partial"}')),
    ]) {
      const response = await s.post(body);
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain("private-");
    }
    expect((await s.post({ ...INPUT, drawing: "x".repeat(2200) })).status).toBe(413);
    expect((await s.post(INPUT, {})).status).toBe(400);
    expect(s.fetch).not.toHaveBeenCalled();
    expect(s.ledger.monthToDate(100).attempts).toBe(0);
  });

  it("validates the provider's allowed pair, model and usage before accepting a result", async () => {
    const forms = ["disallowed outcome", "disallowed check", "different model", "missing usage"] as const;
    let response: (typeof forms)[number] = forms[0];
    const s = setup((request) => {
      const reply = providerReply(request, (options) => {
        if (response === "disallowed outcome") return "motion_lights_compare-zones";
        if (response === "disallowed check") return "occupancy_verify-opening";
        return options[0];
      });
      const body = response === "different model" ? { ...reply, model: "fake-private-model" } : reply;
      return Response.json({ ...body, ...(response === "missing usage" ? { usage: undefined } : {}) });
    });
    await s.save({ key: KEY });
    for (response of forms) {
      const res = await s.post();
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ ok: false, error: "Jev could not complete the room planning check. You can continue locally." });
    }
    expect(s.requests).toHaveLength(4);
    expect(s.ledger.monthToDate(100)).toMatchObject({ attempts: 4, completed: 0, inputTokens: 192, unknownUsage: 1 });
  });

  it("shares the existing quota and flight lock and reuses an equivalent result until it expires", async () => {
    let unblock!: () => void;
    const wait = new Promise<void>((resolve) => (unblock = resolve));
    let started!: () => void;
    const flight = new Promise<void>((resolve) => (started = resolve));
    const s = setup(async (request) => {
      started();
      await wait;
      return Response.json(providerReply(request));
    });
    await s.save({ key: KEY, monthlyRequestLimit: 1 });
    const pending = s.post();
    try {
      await flight;
      const busy = await s.post({}, { "X-Taxis-Request": "1" }, "test");
      expect(busy.status).toBe(409);
      expect(await busy.json()).toMatchObject({ ok: false, error: expect.stringContaining("already running") });
      expect(s.requests).toHaveLength(1);
    } finally {
      unblock();
    }
    const first = await (await pending).json();
    expect(first).toMatchObject({ ok: true, outcome: "occupancy", cached: false });
    s.advance(299_999);
    const reordered = { evidence: Object.fromEntries(Object.entries(INPUT.evidence).reverse()), outcomes: [...INPUT.outcomes].reverse() };
    expect(await (await s.post(reordered)).json()).toEqual({ ...first, cached: true });
    expect((await s.post({ ...INPUT, evidence: { ...INPUT.evidence, placedMotion: 2 } })).status).toBe(429);
    s.advance(1);
    expect((await s.post()).status).toBe(429);
    expect(s.requests).toHaveLength(1);
    expect(s.ledger.monthToDate(1)).toMatchObject({ attempts: 1, completed: 1 });
  });

  it("does not deliver cached advice when configuration is disabled, unkeyed or changed", async () => {
    const s = setup();
    expect(await (await s.post()).json()).toMatchObject({ ok: false, code: "setup" });
    await s.save();
    expect(await (await s.post()).json()).toMatchObject({ ok: false, code: "setup" });
    expect(s.requests).toHaveLength(0);
    await s.save({ key: KEY });
    expect(await (await s.post()).json()).toMatchObject({ ok: true, cached: false });
    await s.save({ enabled: false });
    expect(await (await s.post()).json()).toMatchObject({ ok: false, code: "setup" });
    await s.save();
    expect(await (await s.post()).json()).toMatchObject({ ok: true, cached: false });
    await s.save({ model: "jev-1.13.0" });
    expect(await (await s.post()).json()).toMatchObject({ ok: true, cached: false });
    expect(s.requests.at(-1)?.model).toBe("jev-1.13.0");
    await s.save({ model: "jev-1.13.0", key: "fictional-replacement" });
    expect(await (await s.post()).json()).toMatchObject({ ok: true, cached: false });
    await s.save({ model: "jev-1.13.0", key: null });
    expect(await (await s.post()).json()).toMatchObject({ ok: false, code: "setup" });
    expect(s.requests).toHaveLength(4);
  });

  it("drops an in-flight reply after authorizing settings change and revert without refunding the attempt", async () => {
    let unblock!: () => void;
    const wait = new Promise<void>((resolve) => (unblock = resolve));
    let started!: () => void;
    const flight = new Promise<void>((resolve) => (started = resolve));
    const s = setup(async (request) => {
      started();
      await wait;
      return Response.json(providerReply(request));
    });
    await s.save({ key: KEY });
    const pending = s.post();
    try {
      await flight;
      await s.save({ monthlyRequestLimit: 3 });
      await s.save();
    } finally {
      unblock();
    }
    const response = await pending;
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ ok: false, code: "stale" });
    expect(s.ledger.monthToDate(100)).toMatchObject({ attempts: 1, completed: 1 });
    s.advance(1000);
    expect(await (await s.post()).json()).toMatchObject({ ok: true, cached: false, checkedAt: "2026-03-16T13:15:01.000Z" });
    expect(s.requests).toHaveLength(2);
  });
});
