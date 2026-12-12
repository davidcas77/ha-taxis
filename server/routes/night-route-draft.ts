import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { costUsd, priceFor } from "../../shared/ai.ts";
import { buttonRecord as record } from "../../shared/buttons.ts";
import {
  DRAFT_TESTS,
  type NightRouteDraft,
  type NightRouteDraftInput,
  type NightRouteDraftResponse,
  type NightRouteDraftStrategy,
  type NightRouteDraftTest,
} from "../../shared/night-route-draft.ts";
import type { AppContext } from "../context.ts";

const COOLDOWN_MS = 60_000;
const CACHE_MS = 10 * 60_000;
const MAX_OUTPUT = 512;
const SYSTEM =
  "Select parameters for a synthetic night-light test. Return exactly one plain JSON object with strategy, windowSeconds, luxThreshold and tests. " +
  "Copy strategy from allowedStrategy. For windowSeconds and luxThreshold choose 10, 20 or 30. Select one to four distinct tests from availableTests. " +
  "Favor conservative settings when evidence is incomplete. Do not return prose, entity data, Home Assistant configuration or tool calls.";

type DraftContext = Pick<AppContext, "clock"> & {
  ai: Pick<AppContext["ai"], "complete">;
  aiLedger: Pick<AppContext["aiLedger"], "spentThisMonth">;
  settings: Pick<AppContext["settings"], "ai" | "aiKey">;
};

function draftInput(value: unknown): NightRouteDraftInput | null {
  if (!record(value) || Object.keys(value).length !== 4) return null;
  const { source, coverage, motionLinked, illuminanceLinked } = value;
  return (source === "revision checked" || source === "file import") &&
    (coverage === "possible overlap" || coverage === "incomplete" || coverage === "none reported") &&
    typeof motionLinked === "boolean" &&
    typeof illuminanceLinked === "boolean"
    ? { source, coverage, motionLinked, illuminanceLinked }
    : null;
}

function allowedStrategy({ source, coverage, motionLinked, illuminanceLinked }: NightRouteDraftInput): NightRouteDraftStrategy {
  if (coverage === "possible overlap") return "compare existing rule";
  if (source !== "revision checked" || coverage === "incomplete" || !motionLinked || !illuminanceLinked) return "verify coverage";
  return "simulate candidate";
}

const limitChoice = (value: unknown): value is 10 | 20 | 30 => value === 10 || value === 20 || value === 30;
const testChoice = (value: unknown): value is NightRouteDraftTest => DRAFT_TESTS.some((test) => test === value);

function readDraft(text: string, strategy: NightRouteDraftStrategy): NightRouteDraft | null {
  if (text.length > 512) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!record(value) || Object.keys(value).length !== 4) return null;
  const { windowSeconds, luxThreshold, tests } = value;
  return value.strategy === strategy &&
    limitChoice(windowSeconds) &&
    limitChoice(luxThreshold) &&
    Array.isArray(tests) &&
    tests.length > 0 &&
    tests.length <= DRAFT_TESTS.length &&
    new Set(tests).size === tests.length &&
    tests.every(testChoice)
    ? { strategy, windowSeconds, luxThreshold, tests }
    : null;
}

export function nightRouteDraftRoutes({ settings, ai, aiLedger, clock }: DraftContext) {
  const app = new Hono();
  let pending = false;
  let lastStarted = -Infinity;
  let recent: { key: string; at: number; draft: NightRouteDraft } | null = null;

  app.post("/floor-plan/night-route-draft", bodyLimit({ maxSize: 512 }), async (c) => {
    c.header("Cache-Control", "no-store");
    const facts = draftInput(await c.req.json().catch(() => null));
    if (!facts) return c.json<NightRouteDraftResponse>({ ok: false, error: "The draft requires the fixed night route evidence fields." }, 400);
    const config = settings.ai();
    const model = config.models.strong;
    if (!config.enabled || !model || (config.provider === "anthropic" && !settings.aiKey(config.provider)))
      return c.json<NightRouteDraftResponse>({ ok: true, status: "setup" });

    const strategy = allowedStrategy(facts);
    const prompt = JSON.stringify({ ...facts, allowedStrategy: strategy, availableTests: DRAFT_TESTS });
    const usage = { input: Buffer.byteLength(SYSTEM) + Buffer.byteLength(prompt) + 128, output: Math.min(MAX_OUTPUT, config.maxOutputTokens) };
    const price = priceFor(config, config.provider, model, usage.input);
    if (!price) return c.json<NightRouteDraftResponse>({ ok: true, status: "unpriced" });
    const now = clock();
    const key = JSON.stringify([config.provider, config.baseUrl, model, config.effort, usage.output, prompt]);
    if (recent?.key === key && now - recent.at < CACHE_MS)
      return c.json<NightRouteDraftResponse>({ ok: true, status: "drafted", draft: recent.draft, cached: true });
    const spent = aiLedger.spentThisMonth();
    if (spent >= config.monthlyCapUsd || spent + costUsd(price.price, usage) > config.monthlyCapUsd)
      return c.json<NightRouteDraftResponse>({ ok: true, status: "cap" });
    if (pending || now - lastStarted < COOLDOWN_MS) return c.json<NightRouteDraftResponse>({ ok: true, status: "limited" });
    pending = true;
    lastStarted = now;
    try {
      const answer = await ai.complete("planning", {
        system: SYSTEM,
        messages: [{ role: "user", content: prompt }],
        maxOutputTokens: usage.output,
      });
      const draft = answer.stop === "end" && !answer.toolCalls.length ? readDraft(answer.text, strategy) : null;
      if (!draft) return c.json<NightRouteDraftResponse>({ ok: true, status: "unavailable" });
      recent = { key, at: clock(), draft };
      return c.json<NightRouteDraftResponse>({ ok: true, status: "drafted", draft, cached: false });
    } catch {
      return c.json<NightRouteDraftResponse>({ ok: true, status: "unavailable" });
    } finally {
      pending = false;
    }
  });

  return app;
}
