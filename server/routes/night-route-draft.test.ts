import { describe, expect, it, vi } from "vitest";
import { DEFAULT_AI } from "../../shared/ai.ts";
import type { NightRouteDraftInput } from "../../shared/night-route-draft.ts";
import type { AiAnswer, AiCall } from "../ai/service.ts";
import { nightRouteDraftRoutes } from "./night-route-draft.ts";

const ready: NightRouteDraftInput = { source: "revision checked", coverage: "none reported", motionLinked: true, illuminanceLinked: true };
const draft = { strategy: "simulate candidate", windowSeconds: 10, luxThreshold: 20, tests: ["night entry", "manual override"] };

function fixture() {
  let time = 10_000;
  const config = {
    ...DEFAULT_AI,
    enabled: true,
    models: { ...DEFAULT_AI.models, strong: "fixture-strong" },
    prices: { "fixture-strong": { inputPerMTok: 3, outputPerMTok: 10 } },
  };
  const ai = vi.fn(async (_job: string, _call: AiCall): Promise<AiAnswer> => ({
    tier: "strong",
    provider: config.provider,
    model: config.models.strong,
    text: JSON.stringify(draft),
    stop: "end",
    toolCalls: [],
    costUsd: 0.001,
    usage: { input: 400, output: 12 },
  }));
  const aiKey = vi.fn<() => string | null>(() => "fixture");
  const spent = vi.fn(() => 0);
  const api = nightRouteDraftRoutes({ settings: { ai: () => config, aiKey }, ai: { complete: ai }, aiLedger: { spentThisMonth: spent }, clock: () => time });
  const request = (body: unknown = ready) =>
    api.request("/floor-plan/night-route-draft", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  return {
    request,
    ai,
    aiKey,
    spent,
    config,
    advance: (delta: number) => {
      time += delta;
    },
  };
}

describe("optional anonymous Strong night route draft", () => {
  it("sends a fixed payload and returns an uncached structured draft followed by a cached draft", async () => {
    const f = fixture();
    const response = await f.request();
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ ok: true, status: "drafted", draft, cached: false });
    expect(f.ai).toHaveBeenCalledOnce();
    const [[job, call]] = f.ai.mock.calls;
    expect(job).toBe("planning");
    expect(call.tools).toBeUndefined();
    expect(JSON.parse(call.messages[0].content as string)).toEqual({
      ...ready,
      allowedStrategy: "simulate candidate",
      availableTests: ["night entry", "door already open", "manual override", "stale reading"],
    });
    await expect((await f.request()).json()).resolves.toMatchObject({ status: "drafted", cached: true });
    expect(f.ai).toHaveBeenCalledOnce();
  });

  it("rejects untrusted request fields and skips the provider without key, pricing, or available budget", async () => {
    const f = fixture();
    expect((await f.request({ ...ready, room: "Private room" })).status).toBe(400);
    expect((await f.request({ ...ready, source: "arbitrary prompt" })).status).toBe(400);
    expect((await f.request({ ...ready, room: "Long".repeat(300) })).status).toBe(413);
    f.aiKey.mockReturnValueOnce(null);
    await expect((await f.request()).json()).resolves.toMatchObject({ status: "setup" });
    f.config.models.strong = "unpriced";
    await expect((await f.request()).json()).resolves.toMatchObject({ status: "unpriced" });
    f.config.models.strong = "fixture-strong";
    f.spent.mockReturnValueOnce(f.config.monthlyCapUsd);
    await expect((await f.request()).json()).resolves.toMatchObject({ status: "cap" });
    expect(f.ai).not.toHaveBeenCalled();
  });

  it("allows a configured priced OpenAI-compatible provider with no key", async () => {
    const f = fixture();
    f.config.provider = "openai-compatible";
    f.aiKey.mockReturnValue(null);
    await expect((await f.request()).json()).resolves.toMatchObject({ status: "drafted" });
  });

  it("fails closed if the provider tries to bypass known overlap and does not expose its text", async () => {
    const f = fixture();
    const overlap = { ...ready, coverage: "possible overlap" };
    await expect((await f.request(overlap)).json()).resolves.toEqual({ ok: true, status: "unavailable" });
    expect(f.ai.mock.calls[0][1].messages[0].content).toContain('"allowedStrategy":"compare existing rule"');
    await expect((await f.request(overlap)).json()).resolves.toMatchObject({ status: "limited" });
    f.advance(60_000);
    const valid = await f.ai("planning", {} as AiCall);
    f.ai.mockResolvedValueOnce({ ...valid, text: JSON.stringify({ ...draft, strategy: "compare existing rule", windowSeconds: 99 }) });
    await expect((await f.request(overlap)).json()).resolves.toEqual({ ok: true, status: "unavailable" });
  });

  it("starts at most one call and sends incomplete file evidence for coverage review", async () => {
    const f = fixture();
    const valid = await f.ai("planning", {} as AiCall);
    f.ai.mockClear();
    let release!: () => void;
    f.ai.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ...valid, text: JSON.stringify({ ...draft, strategy: "verify coverage" }) });
        }),
    );
    const first = f.request({ ...ready, source: "file import" });
    await vi.waitFor(() => expect(f.ai).toHaveBeenCalledTimes(1));
    await expect((await f.request()).json()).resolves.toMatchObject({ status: "limited" });
    release();
    await expect((await first).json()).resolves.toMatchObject({ status: "drafted", draft: { strategy: "verify coverage" } });
    expect(f.ai).toHaveBeenCalledOnce();
  });
});
