import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_AI } from "../../shared/ai.ts";
import { settingsStore } from "../settings.ts";
import { TEST_KEY, anthropicMessage, chatCompletion, fakeFetch } from "./fake-fetch.ts";
import { aiLedger } from "./ledger.ts";
import { aiService } from "./service.ts";
import { testStore } from "./test-store.ts";
import type { CompleteResult } from "./types.ts";

const stores: (() => void)[] = [];
afterEach(() => {
  for (const close of stores.splice(0)) close();
});

const request = { messages: [{ role: "user" as const, content: "fixed categories only" }], maxOutputTokens: 512 };
const answer: CompleteResult = {
  text: "{}",
  stop: "end",
  toolCalls: [],
  model: "claude-sonnet-5-5",
  usage: { input: 20, output: 10 },
};

function fixture() {
  const { close, store } = testStore();
  stores.push(close);
  const settings = settingsStore(store.db);
  settings.saveAi({
    ...DEFAULT_AI,
    enabled: true,
    models: { low: "claude-sonnet-5-5", medium: "claude-sonnet-5-5", strong: "claude-sonnet-5-5" },
    monthlyCapUsd: 0.01,
  });
  settings.saveAiKey("anthropic", TEST_KEY);
  const ledger = aiLedger(store.db);
  const complete = vi.fn(async () => answer);
  const service = aiService({ settings, ledger, makeProvider: () => ({ complete, listModels: async () => [] }) });
  return { settings, ledger, complete, service };
}

it("keeps background work behind the shared cap and skips when any month's cost is unknown", async () => {
  const t = fixture();
  const onStart = vi.fn();
  const existing = { job: "test" as const, provider: "anthropic" as const, model: answer.model, inputTokens: 1, outputTokens: 1 };
  t.ledger.record({ ...existing, costUsd: 0.006 });
  await expect(t.service.completeBackground(request, onStart)).resolves.toEqual({ status: "budget" });
  const noPrice = fixture();
  noPrice.ledger.record({ ...existing, costUsd: null });
  await expect(noPrice.service.completeBackground(request, onStart)).resolves.toEqual({ status: "budget" });
  expect(onStart).not.toHaveBeenCalled();
  expect(t.complete).not.toHaveBeenCalled();
  expect(noPrice.complete).not.toHaveBeenCalled();
});

it("requires a key and known price for both supported providers before starting", async () => {
  const t = fixture();
  const onStart = vi.fn();
  t.settings.saveAi({ ...t.settings.ai(), provider: "openai-compatible", models: { low: "custom", medium: "custom", strong: "custom" } });
  await expect(t.service.completeBackground(request, onStart)).resolves.toEqual({ status: "setup" });
  t.settings.saveAiKey("openai-compatible", TEST_KEY);
  await expect(t.service.completeBackground(request, onStart)).resolves.toEqual({ status: "unpriced" });
  expect(t.complete).not.toHaveBeenCalled();
  expect(onStart).not.toHaveBeenCalled();
});

it("keeps a failed background attempt as unknown usage and blocks another automatic call", async () => {
  const t = fixture();
  const onStart = vi.fn();
  t.complete.mockRejectedValueOnce(new Error("synthetic transport failure"));
  await expect(t.service.completeBackground(request, onStart)).rejects.toThrow("synthetic transport failure");
  expect(t.ledger.monthToDate(0.01)).toMatchObject({ calls: 1, unpricedCalls: 1 });
  await expect(t.service.completeBackground(request, onStart)).resolves.toEqual({ status: "budget" });
  expect(onStart).toHaveBeenCalledOnce();
  expect(t.complete).toHaveBeenCalledOnce();
});

it.each([
  ["anthropic", anthropicMessage({ usage: {} })],
  ["openai-compatible", chatCompletion({ usage: { prompt_tokens: 19 } })],
  ["openai-compatible", chatCompletion({ usage: { prompt_tokens: 19, completion_tokens: 2.5 } })],
] as const)("keeps incomplete %s receipts unpriced and blocks another automatic call", async (provider, body) => {
  const t = fixture();
  t.settings.saveAi({ ...t.settings.ai(), provider, prices: { [answer.model]: { inputPerMTok: 2, outputPerMTok: 10 } } });
  t.settings.saveAiKey(provider, TEST_KEY);
  const providerFetch = fakeFetch({ body });
  const service = aiService({ settings: t.settings, ledger: t.ledger, fetch: providerFetch.fetch });
  const onStart = vi.fn();
  await expect(service.completeBackground(request, onStart)).resolves.toMatchObject({ status: "complete", answer: { costUsd: null } });
  expect(t.ledger.monthToDate(0.01)).toMatchObject({ calls: 1, unpricedCalls: 1 });
  await expect(service.completeBackground(request, onStart)).resolves.toEqual({ status: "budget" });
  expect(onStart).toHaveBeenCalledOnce();
  expect(providerFetch.calls).toHaveLength(1);
});

it("yields to existing AI requests and honors the shared reservation while automatic work is running", async () => {
  const t = fixture();
  let release!: (value: CompleteResult) => void;
  t.complete.mockImplementationOnce(
    async () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const foreground = t.service.complete("analysis", request);
  const onStart = vi.fn();
  await expect(t.service.completeBackground(request, onStart)).resolves.toEqual({ status: "busy" });
  expect(onStart).not.toHaveBeenCalled();
  release(answer);
  await foreground;

  t.complete.mockImplementationOnce(
    async () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const background = t.service.completeBackground(request, onStart);
  const waiting = t.service.complete("analysis", request);
  expect(onStart).toHaveBeenCalledOnce();
  expect(t.complete).toHaveBeenCalledTimes(2);
  expect(t.ledger.monthToDate(0.01)).toMatchObject({ calls: 2, unpricedCalls: 1 });
  release(answer);
  await expect(background).resolves.toMatchObject({ status: "complete", answer: { tier: "strong" } });
  await waiting;
  expect(t.complete).toHaveBeenCalledTimes(3);
  expect(t.ledger.monthToDate(0.01)).toMatchObject({ calls: 3, unpricedCalls: 0 });
});
