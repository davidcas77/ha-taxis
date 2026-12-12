import { createHash, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { DEFAULT_HEALTH_OPTIONS, type HealthReport } from "../../shared/health.ts";
import type {
  HomeInvestigationMode,
  HomeInvestigationResponse,
  HomeInvestigationSettings,
  HomeInvestigationStatus,
  InvestigationVerification,
} from "../../shared/home-investigation.ts";
import { jevRecord } from "../../shared/jev.ts";
import { HOME_OBSERVER_INTERVAL_MS } from "../../shared/home-observer.ts";
import type { AppContext } from "../context.ts";
import type { Read } from "../ha/reader.ts";
import { JevError } from "../jev/service.ts";
import {
  investigationChoice,
  investigationPlan,
  investigationTraceTarget,
  homeInvestigationEvidence,
  type InvestigationChoice,
  type InvestigationEvidence,
  type InvestigationTraceTarget,
} from "./investigation-evidence.ts";
import { jevInvestigation, JevInvestigationQuestion } from "./investigation-jev.ts";
import { inspectInvestigationTrace, type ActiveTraceTarget } from "./investigation-trace.ts";
import { reportFromRead } from "./read-report.ts";

const COOLDOWN_MS = 24 * HOME_OBSERVER_INTERVAL_MS;
const FRESH_MS = 5 * 60_000;
const MAX_AGE_MS = 2 * HOME_OBSERVER_INTERVAL_MS;
const PREF_KEY = "home-investigation";
const ATTEMPT_KEY = "home-investigation-attempt-v1";
const SYSTEM = [
  "Choose one safe investigation and verification path for Home Assistant from the supplied cases.",
  "Choose the intervention that best restores affected rooms and active automations. Prefer fixing common upstream events before downstream symptoms.",
  "Use the supplied action sequence to choose which downstream evidence to check first. Focus on an actual automation trigger or condition when it would give useful verification.",
  "Only choose supplied indexes. Reply with exactly one JSON object with integer fields case and path. Do not output text or suggest any other steps.",
].join(" ");

type JevConsent = { revision: string; grant: string };
type Preference = { mode: HomeInvestigationMode; consent: string | null; jevConsent: JevConsent | null; verifyRetainedTrace: boolean };
type Attempt = { hash: string; at: number; choice: InvestigationChoice | null; aiAt: number | null };
type Outcome = {
  fingerprint: string | null;
  readAt: string | null;
  cases: number;
  status: HomeInvestigationStatus;
  aiAt: number | null;
  choice: InvestigationChoice | null;
  cached: boolean;
  verification: { targetKey: string; result: InvestigationVerification } | null;
};
type Dependencies = Pick<AppContext, "db" | "clock" | "settings"> & {
  ai: Pick<AppContext["ai"], "completeBackground">;
  jev?: Pick<AppContext["jev"], "check">;
  available: boolean;
  read: (source: Read, report: HealthReport) => Promise<InvestigationEvidence | null>;
  peek: () => InvestigationEvidence | null;
  verify?: (source: Read, target: ActiveTraceTarget, valid: () => boolean) => Promise<InvestigationVerification>;
};

const empty = (status: HomeInvestigationStatus): Outcome => ({
  fingerprint: null,
  readAt: null,
  cases: 0,
  status,
  aiAt: null,
  choice: null,
  cached: false,
  verification: null,
});
const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());
const modeOf = (value: unknown): HomeInvestigationMode | null => (value === "paused" || value === "local" || value === "ai" || value === "jev" ? value : null);
function jevFailureStatus(error: unknown): HomeInvestigationStatus {
  if (!(error instanceof JevError)) return "unavailable";
  if (error.code === "setup" || error.code === "busy" || error.code === "stale") return error.code;
  return error.status === 429 ? "budget" : "unavailable";
}

const traceKey = (target: InvestigationTraceTarget) =>
  target.kind === "active" ? JSON.stringify([target.kind, target.automation.id, target.itemId, target.input, target.role]) : JSON.stringify(target);

export function homeInvestigation(deps: Dependencies) {
  const { available, clock, db, settings, ai, jev } = deps;
  const get = db.prepare("SELECT value FROM settings WHERE key = ?");
  const put = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const getRevision = db.prepare("SELECT revision FROM setting_revisions WHERE path = '/api/settings/ai'");
  const decode = (key: string) => {
    try {
      return JSON.parse((get.get(key) as { value: string } | undefined)?.value ?? "null");
    } catch {
      return null;
    }
  };
  const saved = decode(PREF_KEY);
  let preference: Preference = {
    mode: modeOf(saved?.mode) ?? "paused",
    consent: typeof saved?.consent === "string" ? saved.consent : null,
    jevConsent:
      saved?.mode === "jev" && typeof saved.jevConsent?.revision === "string" && typeof saved.jevConsent?.grant === "string"
        ? { revision: saved.jevConsent.revision, grant: saved.jevConsent.grant }
        : null,
    verifyRetainedTrace: saved?.verifyRetainedTrace === true,
  };
  const last = decode(ATTEMPT_KEY);
  let attempt: Attempt | null =
    last && typeof last.hash === "string" && Number.isFinite(last.at) && (last.aiAt === null || Number.isFinite(last.aiAt)) ? last : null;
  let outcome = empty("waiting");
  let version = 0;
  let running = false;
  let readAttemptAt: number | null = null;
  let lastTraceAt: number | null = null;
  let currentGuard: (() => boolean) | null = null;
  const aiSetup = () => {
    const config = settings.ai();
    return config.enabled && config.models.strong && settings.aiKey(config.provider) ? config : null;
  };
  const consentFor = () => {
    const config = aiSetup();
    if (!config) return null;
    const revision = (getRevision.get() as { revision: number } | undefined)?.revision ?? 0;
    const target = config.provider === "openai-compatible" ? config.baseUrl : "";
    return createHash("sha256")
      .update(JSON.stringify([config.provider, target, config.models.strong, revision]))
      .digest("hex");
  };
  const savePreference = (next: Preference) => {
    put.run(PREF_KEY, JSON.stringify(next));
    preference = next;
    version += 1;
    outcome = empty("waiting");
    readAttemptAt = null;
  };
  const saveAttempt = (next: Attempt) => {
    put.run(ATTEMPT_KEY, JSON.stringify(next));
    attempt = next;
  };
  const fresh = (readAt: string, limit: number) => {
    const age = clock() - Date.parse(readAt);
    return age >= 0 && age <= limit;
  };
  const jevSetup = () => {
    const config = settings.jev();
    return jev && config.enabled && settings.jevKey() ? config : null;
  };
  const needsJevConsent = () => preference.jevConsent?.revision !== settings.jevRevision();
  const paidStatus = () => {
    if (preference.mode === "jev") return !jevSetup() ? "setup" : needsJevConsent() ? "consent" : null;
    if (preference.mode !== "ai") return "local";
    const consent = consentFor();
    if (!consent) return "setup";
    return preference.consent === consent ? null : "consent";
  };
  const check = async (input: Read, report: HealthReport, monitoringValid: () => boolean) => {
    if (!available || preference.mode === "paused" || running) return;
    const startedVersion = version;
    const valid = () => startedVersion === version && monitoringValid();
    currentGuard = valid;
    readAttemptAt = clock();
    running = true;
    outcome = empty("checking");
    try {
      const evidence = await deps.read(input, report);
      if (!valid()) return;
      if (!evidence || !fresh(evidence.readAt, FRESH_MS)) {
        outcome = { ...empty(evidence ? "stale" : "partial"), readAt: report.readAt };
        return;
      }
      const base = { ...empty("clear"), fingerprint: evidence.fingerprint, cases: evidence.cases, readAt: evidence.readAt };
      outcome = base;
      if (!evidence.cases) return;
      const finish = async (result: Outcome) => {
        outcome = result;
        if (!preference.verifyRetainedTrace) return;
        const choice = result.choice ?? undefined;
        const target = investigationTraceTarget(evidence, choice);
        const targetKey = traceKey(target);
        const consent = preference.consent;
        const jevConsent = preference.jevConsent;
        const stillCurrent = () => {
          if (
            !valid() ||
            !fresh(evidence.readAt, FRESH_MS) ||
            (result.choice && (paidStatus() || preference.consent !== consent || preference.jevConsent !== jevConsent))
          )
            return false;
          try {
            const latest = deps.peek();
            return (
              latest?.readAt === evidence.readAt &&
              latest.fingerprint === evidence.fingerprint &&
              traceKey(investigationTraceTarget(latest, choice)) === targetKey
            );
          } catch {
            return false;
          }
        };
        if (!stillCurrent()) return;
        let verification: InvestigationVerification;
        if (target.kind !== "active") verification = target;
        else {
          if (!deps.verify || (lastTraceAt !== null && clock() - lastTraceAt < HOME_OBSERVER_INTERVAL_MS)) return;
          lastTraceAt = clock();
          verification = await deps.verify(input, target, stillCurrent);
        }
        if (stillCurrent()) outcome = { ...result, verification: { targetKey, result: verification } };
      };
      const status = paidStatus();
      if (status) return await finish({ ...base, status });
      const consent = preference.consent;
      const jevConsent = preference.jevConsent;
      const jevMode = preference.mode === "jev";
      const jevConfig = jevMode ? jevSetup() : null;
      const comparison = jevConfig ? jevInvestigation(jevConfig.model, evidence) : null;
      if (comparison && comparison.kind !== "compare") return await finish({ ...base, status: comparison.kind });
      const hash = createHash("sha256")
        .update(JSON.stringify([...(comparison ? [comparison.request, jevConsent] : [SYSTEM, consent]), evidence.fingerprint]))
        .digest("hex");
      if (
        attempt?.hash === hash &&
        attempt.choice &&
        attempt.aiAt !== null &&
        (!jevMode || (clock() >= attempt.aiAt && clock() - attempt.aiAt < COOLDOWN_MS)) &&
        investigationPlan(evidence, attempt.choice)
      ) {
        return await finish({ ...base, status: "prepared", aiAt: attempt.aiAt, choice: attempt.choice, cached: true });
      }
      if (!jevMode && !evidence.candidates.some(({ paths }) => paths.length > 1) && evidence.candidates.length === 1) {
        return await finish({ ...base, status: "single-path" });
      }
      if (attempt && clock() - attempt.at < COOLDOWN_MS) {
        return await finish({ ...base, status: "cooldown" });
      }
      const current = () =>
        valid() && !paidStatus() && preference.consent === consent && preference.jevConsent === jevConsent && fresh(evidence.readAt, FRESH_MS);
      const sameEvidence = () => {
        const latest = deps.peek();
        return latest?.fingerprint === evidence.fingerprint && (!jevMode || latest.readAt === evidence.readAt);
      };
      if (!current() || !sameEvidence()) {
        outcome = { ...base, status: "stale" };
        return;
      }
      const next = { hash, at: clock(), choice: null, aiAt: null };
      outcome = { ...base, status: "checking" };
      let answer: { status: HomeInvestigationStatus; choice?: InvestigationChoice };
      const start = () => saveAttempt(next);
      if (comparison && jev) {
        try {
          const review = await jev.check(comparison.request, start);
          const choice = comparison.pick(review.answers[JevInvestigationQuestion]);
          answer = choice && investigationPlan(evidence, choice) ? { status: "prepared", choice } : { status: "ambiguous" };
        } catch (error) {
          answer = { status: jevFailureStatus(error) };
        }
      } else if (!jevMode) {
        const result = await ai.completeBackground({ system: SYSTEM, messages: [{ role: "user", content: evidence.prompt }], maxOutputTokens: 512 }, start);
        if (result.status !== "complete") answer = result;
        else {
          const { stop, toolCalls, costUsd, text } = result.answer;
          const choice = stop === "end" && !toolCalls.length && costUsd !== null ? investigationChoice(text, evidence) : null;
          answer = choice ? { status: "prepared", choice } : { status: "unavailable" };
        }
      } else {
        return await finish({ ...base, status: "setup" });
      }
      if (!valid()) return;
      if (!current()) {
        const currentStatus = paidStatus();
        if (currentStatus) return await finish({ ...base, status: currentStatus });
        outcome = { ...base, status: "stale" };
        return;
      }
      if (!sameEvidence()) {
        outcome = { ...base, status: "stale" };
        return;
      }
      const { choice } = answer;
      if (!choice) return await finish({ ...base, status: answer.status });
      const aiAt = clock();
      saveAttempt({ ...next, aiAt, choice });
      await finish({ ...base, status: "prepared", aiAt, choice });
    } catch {
      if (valid()) outcome = { ...outcome, status: "unavailable" };
    } finally {
      if (startedVersion === version && !monitoringValid()) outcome = { ...empty("stale"), readAt: report.readAt };
      running = false;
    }
  };

  const monitorPaused = () => {
    if (preference.consent || preference.jevConsent) savePreference({ ...preference, consent: null, jevConsent: null });
  };
  const readFailed = () => {
    version += 1;
    readAttemptAt = clock();
    outcome = empty("unavailable");
  };
  const routes = (monitorEnabled: () => boolean, reschedule: () => void) => {
    const app = new Hono();
    const view = (): HomeInvestigationSettings => ({
      ok: true,
      available,
      monitorEnabled: monitorEnabled(),
      mode: preference.mode,
      needsConsent:
        (preference.mode === "ai" && (!preference.consent || preference.consent !== consentFor())) || (preference.mode === "jev" && needsJevConsent()),
      verifyRetainedTrace: preference.verifyRetainedTrace,
      jevReady: !!jevSetup(),
      jevRevision: settings.jevRevision(),
    });
    app.get("/settings/home-investigation", (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(view());
    });
    app.put("/settings/home-investigation", bodyLimit({ maxSize: 1024 }), async (c) => {
      const body: unknown = await c.req.json().catch(() => null);
      const request = jevRecord(body) ? body : {};
      const changesMode = "mode" in request;
      const changesVerification = "verifyRetainedTrace" in request;
      const mode = changesMode ? modeOf(request.mode) : preference.mode;
      const traceOptIn = changesVerification ? request.verifyRetainedTrace : preference.verifyRetainedTrace;
      const grantsJev = "allowUnattendedJev" in request || "jevRevision" in request;
      if (
        !mode ||
        typeof traceOptIn !== "boolean" ||
        (!changesMode && !changesVerification) ||
        Object.keys(request).some((key) => !["mode", "verifyRetainedTrace", "allowUnattendedJev", "jevRevision"].includes(key)) ||
        (grantsJev && (request.mode !== "jev" || request.allowUnattendedJev !== true || typeof request.jevRevision !== "string"))
      ) {
        return c.json<HomeInvestigationSettings>({ ok: false, error: "Choose an investigation mode or retained trace preference." }, 400);
      }
      if (!available) return c.json<HomeInvestigationSettings>({ ok: false, error: "Home investigation requires the supervised Taxis app." }, 409);
      if (changesMode && mode === "ai" && !monitorEnabled()) {
        return c.json<HomeInvestigationSettings>({ ok: false, error: "Enable the local Home monitor before allowing AI investigation." }, 409);
      }
      if (grantsJev && (!monitorEnabled() || !jevSetup())) {
        return c.json<HomeInvestigationSettings>(
          { ok: false, error: "Enable the local Home monitor and configure Jev before allowing unattended checks." },
          409,
        );
      }
      if (grantsJev && request.jevRevision !== settings.jevRevision()) {
        return c.json<HomeInvestigationSettings>({ ok: false, error: "Jev settings changed. Review them before allowing unattended checks." }, 409);
      }
      if (changesVerification && traceOptIn && (mode === "paused" || !monitorEnabled())) {
        return c.json<HomeInvestigationSettings>({ ok: false, error: "Enable Home monitoring and investigation before allowing retained trace checks." }, 409);
      }
      const jevConsent = mode === "jev" ? (grantsJev ? { revision: settings.jevRevision(), grant: randomUUID() } : preference.jevConsent) : null;
      savePreference({ mode, consent: mode === "ai" ? (changesMode ? consentFor() : preference.consent) : null, jevConsent, verifyRetainedTrace: traceOptIn });
      if (mode !== "paused") reschedule();
      return c.json(view());
    });
    app.get("/health/home-investigation", (c) => {
      c.header("Cache-Control", "no-store");
      const mode = preference.mode;
      let result = !available || mode === "paused" ? empty("paused") : monitorEnabled() ? outcome : empty("monitor-paused");
      let plan = null;
      let verification = null;
      if (result.fingerprint && result.readAt) {
        const evidence = (() => {
          try {
            return currentGuard?.() && fresh(result.readAt, MAX_AGE_MS) ? deps.peek() : null;
          } catch {
            return null;
          }
        })();
        if (!evidence || evidence.fingerprint !== result.fingerprint || !fresh(evidence.readAt, MAX_AGE_MS)) {
          result = { ...empty("stale"), readAt: result.readAt };
        } else {
          const currentAiStatus = paidStatus();
          if (currentAiStatus && result.status === "prepared") {
            result = { ...result, status: currentAiStatus, aiAt: null, choice: null, cached: false, verification: null };
          }
          if (result.status !== "stale") plan = investigationPlan(evidence, result.choice ?? undefined);
          if (plan && preference.verifyRetainedTrace && result.verification) {
            const target = investigationTraceTarget(evidence, result.choice ?? undefined);
            if (traceKey(target) === result.verification.targetKey) verification = result.verification.result;
          }
        }
      }
      return c.json<HomeInvestigationResponse>({
        ok: true,
        available,
        mode,
        status: result.status,
        source: plan ? (result.choice ? (mode === "jev" ? "jev" : "strong") : "local") : null,
        attemptedAt: mode === "paused" || !monitorEnabled() ? null : iso(readAttemptAt),
        readAt: result.readAt,
        aiAt: iso(result.aiAt),
        cached: result.cached,
        cases: result.cases,
        plan,
        verification,
      });
    });
    return app;
  };
  return { check, routes, monitorPaused, readFailed };
}

export function homeInvestigationForContext(ctx: AppContext, available: boolean) {
  return homeInvestigation({
    ...ctx,
    available,
    read: async (source, report) => {
      const snapshot = await ctx.reader.references(source, false, true);
      return homeInvestigationEvidence(source.live, report, snapshot, source.raw.integrations !== undefined);
    },
    peek: () => {
      const evidence = ctx.reader.currentReferenceEvidence();
      if (!evidence) return null;
      const { read, snapshot } = evidence;
      const report = reportFromRead(ctx, read, DEFAULT_HEALTH_OPTIONS, "reporting");
      return homeInvestigationEvidence(read.live, report, snapshot, read.raw.integrations !== undefined);
    },
    verify: (source, target, valid) => inspectInvestigationTrace(ctx, source, target, valid),
  });
}
