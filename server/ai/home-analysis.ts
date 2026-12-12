import { createHash } from "node:crypto";
import { Hono } from "hono";
import { costUsd, priceFor } from "../../shared/ai.ts";
import { HEALTH_LIMITS, type HealthOptions, type HealthReport } from "../../shared/health.ts";
import {
  groupHomeHealth,
  HOME_ANALYSIS_CASES,
  HOME_ANALYSIS_FRESH_MS,
  homeDiagnosisLinks,
  type HomeAnalysisResponse,
  type HomeAnalysisSettingsResponse,
} from "../../shared/home-analysis.ts";
import type { Hierarchy } from "../../shared/types.ts";
import type { AppContext } from "../context.ts";
import { readHealthReport } from "../health/read-report.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const OUTPUT_TOKENS = 512;
const ENABLED_KEY = "home-analysis-enabled";
const ATTEMPT_KEY = "home-analysis-attempt";
const SYSTEM =
  "Prioritize the supplied Home Assistant health cases by impact among cases of the same severity. Consider the number of findings, affected rooms and affected helpers. Incomplete coverage lowers confidence. Return only a JSON array containing all supplied case indexes exactly once in priority order. Do not generate any actions or text.";

type Attempt = { hash: string; at: number; order: number[] | null; rankedAt?: string };
type AnalysisRequest = { readAt: string; options: HealthOptions };
type AnalysisContext = Pick<AppContext, "db" | "settings" | "clock"> & {
  ai: Pick<AppContext["ai"], "completeBackground">;
  aiLedger: Pick<AppContext["aiLedger"], "spentThisMonth">;
};
type HealthReader = (options: HealthOptions) => Promise<{ report: HealthReport; h: Hierarchy } | null>;

function requestOf(body: unknown): AnalysisRequest | null {
  if (typeof body !== "object" || body === null || !("readAt" in body) || !("options" in body)) return null;
  const { readAt, options } = body;
  if (typeof readAt !== "string" || readAt.length !== 24 || !Number.isFinite(Date.parse(readAt))) return null;
  if (typeof options !== "object" || options === null || !("unavailableHours" in options) || !("staleDays" in options)) return null;
  const { unavailableHours, staleDays } = options;
  return typeof unavailableHours === "number" &&
    Number.isFinite(unavailableHours) &&
    unavailableHours >= HEALTH_LIMITS.unavailableHours.min &&
    unavailableHours <= HEALTH_LIMITS.unavailableHours.max &&
    typeof staleDays === "number" &&
    Number.isFinite(staleDays) &&
    staleDays >= HEALTH_LIMITS.staleDays.min &&
    staleDays <= HEALTH_LIMITS.staleDays.max
    ? { readAt, options: { unavailableHours, staleDays } }
    : null;
}

function orderOf(text: string, count: number): number[] | null {
  if (text.length > 128) return null;
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) &&
      value.length === count &&
      new Set(value).size === count &&
      value.every((index: unknown) => typeof index === "number" && Number.isInteger(index) && index >= 0 && index < count)
      ? value
      : null;
  } catch {
    return null;
  }
}

export function homeAnalysisRoutes(ctx: AnalysisContext, read: HealthReader) {
  const app = new Hono();
  const get = ctx.db.prepare("SELECT value FROM settings WHERE key = ?");
  const put = ctx.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const readValue = (key: string) => (get.get(key) as { value: string } | undefined)?.value;
  const enabled = () => readValue(ENABLED_KEY) === "true";
  const attempt = (): Attempt | null => {
    try {
      return JSON.parse(readValue(ATTEMPT_KEY) ?? "null") as Attempt | null;
    } catch {
      return null;
    }
  };
  let pending: { hash: string; result: Promise<HomeAnalysisResponse> } | null = null;
  let version = 0;

  app.get("/settings/home-analysis", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json<HomeAnalysisSettingsResponse>({ ok: true, enabled: enabled() });
  });
  app.put("/settings/home-analysis", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || !("enabled" in body) || typeof body.enabled !== "boolean") {
      return c.json<HomeAnalysisSettingsResponse>({ ok: false, error: "Choose whether to use automatic home analysis." }, 400);
    }
    if (enabled() !== body.enabled) version += 1;
    put.run(ENABLED_KEY, String(body.enabled));
    return c.json<HomeAnalysisSettingsResponse>({ ok: true, enabled: enabled() });
  });

  app.post("/ai/home-analysis", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!enabled()) return c.json<HomeAnalysisResponse>({ ok: true, status: "off" });
    const requestVersion = version;
    const consenting = () => enabled() && requestVersion === version;
    const request = requestOf(await c.req.json().catch(() => null));
    if (!request) return c.json<HomeAnalysisResponse>({ ok: false, error: "A current Health report is needed." }, 400);
    const fresh = () => {
      const age = ctx.clock() - Date.parse(request.readAt);
      return age >= 0 && age <= HOME_ANALYSIS_FRESH_MS;
    };
    if (!fresh()) return c.json<HomeAnalysisResponse>({ ok: true, status: "stale" });

    const lease = await read(request.options).catch(() => null);
    if (!lease) return c.json<HomeAnalysisResponse>({ ok: true, status: "unavailable" });
    if (lease.report.readAt !== request.readAt || !fresh()) return c.json<HomeAnalysisResponse>({ ok: true, status: "stale" });
    if (!consenting()) return c.json<HomeAnalysisResponse>({ ok: true, status: "off" });
    const ai = ctx.settings.ai();
    const model = ai.models.strong;
    const key = ctx.settings.aiKey(ai.provider);
    if (!ai.enabled || !model || !key) {
      return c.json<HomeAnalysisResponse>({ ok: true, status: "setup" });
    }
    const sameProvider = () => {
      const current = ctx.settings.ai();
      return (
        current.enabled &&
        current.provider === ai.provider &&
        current.baseUrl === ai.baseUrl &&
        current.models.strong === model &&
        ctx.settings.aiKey(ai.provider) === key
      );
    };
    const candidates = groupHomeHealth(lease.report.findings).slice(0, HOME_ANALYSIS_CASES);
    if (new Set(candidates.map(({ severity }) => severity)).size >= candidates.length) {
      return c.json<HomeAnalysisResponse>({ ok: true, status: "insufficient" });
    }
    const candidateIds = candidates.map(({ id }) => id);
    // Construct the only provider-bound data from fixed enums, ordinal positions
    // and small counts. Never send household identifiers or text.
    const bounded = (count: number) => Math.min(count, 20);
    const prompt = JSON.stringify({
      incompleteCoverage: lease.report.notes.length > 0 || lease.report.checked.unreadable > 0,
      cases: candidates.map((issue, index) => {
        const { areas, helpers } = homeDiagnosisLinks(lease.h, issue);
        return {
          index,
          check: issue.check,
          severity: issue.severity,
          findings: bounded(issue.findings.length),
          rooms: bounded(areas.length),
          helpers: bounded(helpers.length),
        };
      }),
    });
    const maxOutputTokens = Math.min(OUTPUT_TOKENS, ai.maxOutputTokens);
    const usage = { input: Buffer.byteLength(SYSTEM) + Buffer.byteLength(prompt) + 128, output: maxOutputTokens };
    const price = priceFor(ai, ai.provider, model, usage.input);
    if (!price) return c.json<HomeAnalysisResponse>({ ok: true, status: "unpriced" });
    const spent = ctx.aiLedger.spentThisMonth();
    const hash = createHash("sha256")
      .update(JSON.stringify([SYSTEM, candidateIds, prompt, ai.provider, ai.baseUrl, model]))
      .digest("hex");
    const resultFor = async (result: Promise<HomeAnalysisResponse>) => {
      const response = await result;
      if (!consenting()) return c.json<HomeAnalysisResponse>({ ok: true, status: "off" });
      if (!sameProvider()) return c.json<HomeAnalysisResponse>({ ok: true, status: "setup" });
      if (!fresh()) return c.json<HomeAnalysisResponse>({ ok: true, status: "stale" });
      return c.json(response);
    };
    if (pending?.hash === hash) return resultFor(pending.result);
    const previous = attempt();
    if (previous?.hash === hash) {
      const order = orderOf(JSON.stringify(previous.order), candidates.length);
      return c.json<HomeAnalysisResponse>(
        order && previous.rankedAt
          ? { ok: true, status: "ranked", candidateIds, order, rankedAt: previous.rankedAt, cached: true }
          : { ok: true, status: "unchanged" },
      );
    }
    if (spent >= ai.monthlyCapUsd || spent + costUsd(price.price, usage) > ai.monthlyCapUsd) {
      return c.json<HomeAnalysisResponse>({ ok: true, status: "cap" });
    }
    const now = ctx.clock();
    if (pending || (previous && now - previous.at < DAY_MS)) return c.json<HomeAnalysisResponse>({ ok: true, status: "limited" });
    // Record the attempt before sending anything. The cooldown also survives a
    // restart, slow provider, invalid reply or lost response.
    const started: Attempt = { hash, at: now, order: null };
    const result = ctx.ai
      .completeBackground({ system: SYSTEM, messages: [{ role: "user", content: prompt }], maxOutputTokens }, () =>
        put.run(ATTEMPT_KEY, JSON.stringify(started)),
      )
      .then<HomeAnalysisResponse>((completion) => {
        if (completion.status !== "complete") {
          const status = completion.status === "busy" ? "limited" : completion.status === "budget" ? "cap" : completion.status;
          return { ok: true, status };
        }
        if (!consenting() || !sameProvider() || !fresh()) return { ok: true, status: "unavailable" };
        const answer = completion.answer;
        const order = answer.stop === "end" && !answer.toolCalls.length && answer.costUsd !== null ? orderOf(answer.text, candidates.length) : null;
        if (!order) return { ok: true, status: "unavailable" };
        const ranked = { ...started, order, rankedAt: new Date(ctx.clock()).toISOString() };
        put.run(ATTEMPT_KEY, JSON.stringify(ranked));
        return { ok: true, status: "ranked", candidateIds, order, rankedAt: ranked.rankedAt, cached: false };
      })
      .catch((): HomeAnalysisResponse => ({ ok: true, status: "unavailable" }))
      .finally(() => {
        pending = null;
      });
    pending = { hash, result };
    return resultFor(result);
  });

  return app;
}

export function homeAnalysisForContext(ctx: AppContext) {
  return homeAnalysisRoutes(ctx, (options) => (ctx.ha && ctx.rest ? readHealthReport(ctx, false, options) : Promise.resolve(null)));
}
