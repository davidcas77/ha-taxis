import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { DEFAULT_HEALTH_OPTIONS, type HealthReport } from "../../shared/health.ts";
import {
  HOME_OBSERVER_INTERVAL_MS,
  type HomeObservationSnapshot,
  type HomeObserverResponse,
  type HomeObserverSettingsResponse,
} from "../../shared/home-observer.ts";
import type { AppContext } from "../context.ts";
import type { Read } from "../ha/reader.ts";
import { homeInvestigationForContext, type homeInvestigation } from "./home-investigation.ts";
import { homeMotionLight } from "./home-motion-light.ts";
import { readHealthReport } from "./read-report.ts";

const HANDOFF_MS = 1000;
const BUSY_RETRY_MS = 60_000;
const MAX_TRACKED_CASES = 1000;
const OBSERVED_CHECKS = ["groups", "unavailable"] as const;
const KEY = "home-observer";

type ObservedCase = { check: (typeof OBSERVED_CHECKS)[number]; severity: "error" | "warning"; signature: string };
type Baseline = Record<string, ObservedCase>;
type Saved = {
  enabled: boolean;
  lastAttempt: number | null;
  failed: boolean;
  snapshot: HomeObservationSnapshot | null;
  cases: Baseline;
  capped: boolean;
};
type Dependencies = {
  db: DatabaseSync;
  available: boolean;
  clock: () => number;
  readGuard: () => (() => boolean) | null;
  read: () => Promise<HealthReport | { report: HealthReport; read: Read }>;
  investigation?: ReturnType<typeof homeInvestigation>;
  motionLight?: ReturnType<typeof homeMotionLight>;
};

const EMPTY: Saved = { enabled: false, lastAttempt: null, failed: false, snapshot: null, cases: {}, capped: false };
const toTime = (ms: number) => new Date(ms).toISOString();

function observe(report: HealthReport, previous: Saved) {
  const relevant = report.findings.filter(({ check, severity }) => OBSERVED_CHECKS.some((key) => key === check) && severity !== "info");
  const capped = relevant.length > MAX_TRACKED_CASES;
  const cases: Baseline = {};
  for (const { id, check, severity, entities, entity } of relevant.slice(0, MAX_TRACKED_CASES)) {
    if ((check !== "groups" && check !== "unavailable") || severity === "info") continue;
    // Keep only an internal identity and category. No household names or configs
    // are stored as part of the background monitoring record.
    const signature = createHash("sha256")
      .update(JSON.stringify([...(entities ?? (entity ? [entity] : []))].sort()))
      .digest("hex");
    cases[createHash("sha256").update(id).digest("hex")] = { check, severity, signature };
  }
  const comparison = !previous.snapshot ? "baseline" : capped || previous.capped ? "partial" : "comparable";
  const changes =
    comparison === "baseline"
      ? []
      : OBSERVED_CHECKS.map((check) => {
          const current = Object.entries(cases).filter(([, item]) => item.check === check);
          return {
            check,
            detected: previous.capped ? 0 : current.filter(([id]) => !previous.cases[id]).length,
            cleared: capped ? 0 : Object.entries(previous.cases).filter(([id, item]) => item.check === check && !cases[id]).length,
            escalated: current.filter(([id, item]) => item.severity === "error" && previous.cases[id]?.severity === "warning").length,
            inputsChanged: current.filter(([id, item]) => previous.cases[id]?.signature && item.signature !== previous.cases[id].signature).length,
          };
        });
  const snapshot: HomeObservationSnapshot = { readAt: report.readAt, caseCount: relevant.length, comparison, changes };
  return { capped, cases, snapshot };
}

export function homeObserverRoutes(deps: Dependencies) {
  const app = new Hono();
  const get = deps.db.prepare("SELECT value FROM settings WHERE key = ?");
  const put = deps.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  let saved: Saved = EMPTY;
  try {
    const row = get.get(KEY) as { value: string } | undefined;
    if (row) saved = { ...EMPTY, ...JSON.parse(row.value) };
  } catch {
    // Invalid settings leave the observer disabled.
  }
  const save = (next: Saved) => {
    put.run(KEY, JSON.stringify(next));
    saved = next;
  };
  const enabled = () => deps.available && saved.enabled === true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let preferenceVersion = 0;
  const schedule = (delay?: number) => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!enabled() || running) return;
    const sinceLast = saved.lastAttempt === null ? HOME_OBSERVER_INTERVAL_MS : deps.clock() - saved.lastAttempt;
    const untilNext = Math.min(HOME_OBSERVER_INTERVAL_MS, HOME_OBSERVER_INTERVAL_MS - sinceLast);
    timer = setTimeout(
      () => {
        timer = null;
        void check();
      },
      delay ?? Math.max(HANDOFF_MS, untilNext),
    );
    timer.unref();
  };
  const check = async () => {
    if (!enabled() || running) return;
    const guard = deps.readGuard();
    if (!guard) {
      schedule(BUSY_RETRY_MS);
      return;
    }
    const version = preferenceVersion;
    const valid = () => enabled() && version === preferenceVersion && guard();
    running = true;
    try {
      save({ ...saved, lastAttempt: deps.clock(), failed: true });
      const result = await deps.read();
      const report = "report" in result ? result.report : result;
      // Pause invalidates a read already in flight. If a user started Apply
      // while reading, discard the check and try later without blocking Apply.
      if (valid()) {
        save({ ...saved, ...observe(report, saved), failed: false });
        if ("read" in result) {
          void deps.investigation?.check(result.read, report, valid);
          void deps.motionLight?.check(result.read.live, valid);
        }
      }
    } catch {
      // Retain the last successful observation. No upstream text is stored or returned.
      if (valid()) {
        deps.investigation?.readFailed();
        deps.motionLight?.readFailed();
      }
    } finally {
      running = false;
      schedule(enabled() && version === preferenceVersion && !guard() ? BUSY_RETRY_MS : undefined);
    }
  };

  app.get("/settings/home-observer", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json<HomeObserverSettingsResponse>({ ok: true, available: deps.available, enabled: enabled() });
  });
  app.put("/settings/home-observer", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || !("enabled" in body) || typeof body.enabled !== "boolean") {
      return c.json<HomeObserverSettingsResponse>({ ok: false, error: "Choose whether to use the local Home monitor." }, 400);
    }
    if (!deps.available) return c.json<HomeObserverSettingsResponse>({ ok: false, error: "The Home monitor requires the supervised Taxis app." }, 409);
    if (saved.enabled !== body.enabled) {
      preferenceVersion += 1;
      save({ ...saved, enabled: body.enabled });
      if (!body.enabled) {
        deps.investigation?.monitorPaused();
        deps.motionLight?.pause();
      }
      schedule();
    }
    return c.json<HomeObserverSettingsResponse>({ ok: true, available: deps.available, enabled: enabled() });
  });
  app.get("/health/home-observer", (c) => {
    c.header("Cache-Control", "no-store");
    const { lastAttempt, failed, snapshot } = saved;
    return c.json<HomeObserverResponse>({
      ok: true,
      available: deps.available,
      enabled: enabled(),
      running,
      lastAttemptAt: lastAttempt === null ? null : toTime(lastAttempt),
      failed,
      stale: !!snapshot && deps.clock() - Date.parse(snapshot.readAt) > HOME_OBSERVER_INTERVAL_MS * 2,
      snapshot,
    });
  });
  if (deps.investigation)
    app.route(
      "/",
      deps.investigation.routes(enabled, () => schedule(HANDOFF_MS)),
    );
  if (deps.motionLight) app.route("/", deps.motionLight.routes(enabled));
  schedule();
  return app;
}

export function homeObserverForContext(ctx: AppContext) {
  const available = ctx.mode === "app" && ctx.target.ok && ctx.target.target.mode === "app" && Boolean(ctx.ha && ctx.rest);
  return homeObserverRoutes({
    db: ctx.db,
    available,
    clock: ctx.clock,
    readGuard: () => ctx.reader.backgroundReadGuard(),
    read: () => readHealthReport(ctx, false, DEFAULT_HEALTH_OPTIONS, "reporting"),
    investigation: homeInvestigationForContext(ctx, available),
    motionLight: homeMotionLight({
      db: ctx.db,
      available,
      rest: ctx.rest,
      clock: ctx.clock,
      currentHierarchy: () => ctx.reader.currentHierarchy(),
      redact: ctx.redact,
    }),
  });
}
