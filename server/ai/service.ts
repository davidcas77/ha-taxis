import {
  AI_TASK_TIERS,
  TIER_LABEL,
  costUsd,
  formatUsd,
  priceFor,
  type AiTask,
  type AiTier,
  type AiProviderId,
  type AiTestResult,
  type LedgerJob,
  type ModelInfo,
} from "../../shared/ai.ts";
import { checkBaseUrl } from "../../shared/ai-url.ts";
import type { settingsStore } from "../settings.ts";
import type { FetchLike } from "./http.ts";
import type { AiLedger } from "./ledger.ts";
import { makeProvider, type ProviderFactory } from "./provider.ts";
import { AiError, type CompleteRequest, type CompleteResult } from "./types.ts";

// The one way anything in Taxis calls an AI model. It reads the saved settings
// and key, refuses when AI is off or this month's spending has reached the cap,
// makes the call, and records what it used. Nothing here reaches Home Assistant:
// a model only ever returns text and tool calls for the caller to look at.

export type AiCall = Omit<CompleteRequest, "model" | "effort" | "maxOutputTokens"> & { maxOutputTokens?: number };
export type AiAnswer = CompleteResult & { tier: AiTier; provider: AiProviderId; costUsd: number | null };
export type BackgroundAiResult = { status: "complete"; answer: AiAnswer } | { status: "setup" | "unpriced" | "budget" | "busy" };

export type AiServiceDeps = {
  settings: ReturnType<typeof settingsStore>;
  ledger: AiLedger;
  fetch?: FetchLike;
  makeProvider?: ProviderFactory;
  clock?: () => number;
};

export const TEST_PROMPT = "Reply with the single word: ready";

export function aiService(deps: AiServiceDeps) {
  const make = deps.makeProvider ?? makeProvider;
  const now = deps.clock ?? Date.now;
  type Settings = ReturnType<typeof deps.settings.ai>;
  const pending = new Set<{ reserved: number | null }>();
  let background: Promise<AiAnswer> | null = null;
  const upperCost = (s: Settings, model: string, call: AiCall) => {
    const input = Buffer.byteLength(JSON.stringify(call)) + 512;
    const output = Math.min(call.maxOutputTokens ?? s.maxOutputTokens, s.maxOutputTokens);
    const price = priceFor(s, s.provider, model, input);
    return price ? costUsd(price.price, { input, output }) : null;
  };

  // Only this function can select a model; tasks cannot bypass tier routing.
  async function run(job: LedgerJob, tier: AiTier, call: AiCall, automatic = false): Promise<AiAnswer> {
    const s = deps.settings.ai();
    if (!s.enabled) throw new AiError("disabled", "AI is off. Turn it on in Settings first.");
    const model = s.models[tier];
    if (!model) throw new AiError("no-model", `Choose a model for the ${TIER_LABEL[tier]} tier in Settings first.`);
    const key = deps.settings.aiKey(s.provider);
    if (s.provider === "anthropic" && !key) throw new AiError("no-key", "Enter your Anthropic API key in Settings first.");

    // Checked before every call, so a loop can't run past the cap by more than
    // the one call in flight.
    const spent = deps.ledger.spentThisMonth();
    if (spent >= s.monthlyCapUsd) {
      throw new AiError(
        "cap",
        `AI is paused: this month's spending (${formatUsd(spent)}) has reached the cap (${formatUsd(s.monthlyCapUsd)}). Raise the cap in Settings, or wait for next month (the month changes at midnight UTC).`,
      );
    }

    const reserved = automatic || background ? upperCost(s, model, call) : null;
    if (!automatic && background) {
      const alreadyReserved = [...pending].reduce((total, entry) => total + (entry.reserved ?? Infinity), 0);
      if (reserved === null || spent + alreadyReserved + reserved > s.monthlyCapUsd) {
        await background.catch(() => {});
        return run(job, tier, call);
      }
    }

    const entry = { reserved };
    pending.add(entry);
    try {
      const provider = make({ provider: s.provider, baseUrl: s.baseUrl, key, fetch: deps.fetch });
      const request = { ...call, model, effort: s.effort, maxOutputTokens: Math.min(call.maxOutputTokens ?? s.maxOutputTokens, s.maxOutputTokens) };
      const source = { job, provider: s.provider, model };
      const row = automatic ? deps.ledger.reserve(source) : null;
      const result = await provider.complete(request);
      const found = result.usage.missing ? null : priceFor(s, s.provider, model, result.usage.input);
      const cost = found ? costUsd(found.price, result.usage) : null;
      const usage = { inputTokens: result.usage.input, outputTokens: result.usage.output, costUsd: cost };
      if (row === null) deps.ledger.record({ ...source, ...usage });
      else deps.ledger.settle(row, usage);
      return { ...result, tier, provider: s.provider, costUsd: cost };
    } finally {
      pending.delete(entry);
    }
  }

  return {
    async complete(task: AiTask, call: AiCall): Promise<AiAnswer> {
      if (!Object.hasOwn(AI_TASK_TIERS, task)) throw new AiError("config", "Choose a supported AI task.");
      return run(task, AI_TASK_TIERS[task], call);
    },

    // Automatic work yields to requests already underway and uses the same
    // budget and ledger as a manual request. onStart persists the cooldown
    // before the provider gets anything.
    async completeBackground(call: AiCall, onStart: () => void): Promise<BackgroundAiResult> {
      if (pending.size || background) return { status: "busy" };
      const s = deps.settings.ai();
      const model = s.models.strong;
      if (!s.enabled || !model || !deps.settings.aiKey(s.provider)) return { status: "setup" };
      const reserved = upperCost(s, model, call);
      if (reserved === null) return { status: "unpriced" };
      const usage = deps.ledger.monthToDate(s.monthlyCapUsd);
      if (usage.unpricedCalls || usage.spentUsd >= s.monthlyCapUsd || usage.spentUsd + reserved > s.monthlyCapUsd) return { status: "budget" };
      onStart();
      const request = run("planning", "strong", call, true).finally(() => {
        background = null;
      });
      background = request;
      return { status: "complete", answer: await request };
    },

    // The models a service offers. Uses the saved provider, address and key, or
    // what the user typed but hasn't saved. The saved key goes only to the saved
    // address: asking about another one needs a key in the request.
    async models(typed: { provider?: AiProviderId; baseUrl?: string; key?: string } = {}): Promise<ModelInfo[]> {
      const s = deps.settings.ai();
      const provider = typed.provider ?? s.provider;
      let baseUrl = s.baseUrl;
      let sameTarget = provider === s.provider;
      if (provider === "openai-compatible" && typed.baseUrl !== undefined) {
        const checked = checkBaseUrl(typed.baseUrl);
        if (!checked.ok) throw new AiError("config", checked.error);
        sameTarget &&= checked.url === s.baseUrl;
        baseUrl = checked.url;
      }
      const key = typed.key ?? (sameTarget ? deps.settings.aiKey(provider) : null);
      return make({ provider, baseUrl, key, fetch: deps.fetch }).listModels();
    },

    // Test connection: a tiny prompt to one explicitly selected tier, with the
    // saved settings. It is a real call, so it counts against the cap.
    async test(tier: AiTier = "low"): Promise<AiTestResult> {
      const s = deps.settings.ai();
      const started = now();
      const answer = await run("test", tier, {
        system: "You are checking that a connection works. Answer in one word.",
        messages: [{ role: "user", content: TEST_PROMPT }],
        // Enough for a model that thinks first, small enough to stay cheap.
        maxOutputTokens: 1024,
      });
      return {
        reply: answer.text.trim(),
        model: answer.model || s.models[tier],
        provider: answer.provider,
        tier,
        inputTokens: answer.usage.input,
        outputTokens: answer.usage.output,
        costUsd: answer.costUsd,
        ms: now() - started,
        stop: answer.stop,
      };
    },
  };
}

export type AiService = ReturnType<typeof aiService>;
