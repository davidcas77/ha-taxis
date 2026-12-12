import { Hono } from "hono";

import {
  isLuxSensor,
  type AutomationExplanationResponse,
  type AutomationRunResponse,
  type LuxComparisonResponse,
  type LuxHistoryComparison,
} from "../../shared/automation-explanation.ts";
import { isObj } from "../../shared/health/automation-scan.ts";
import type { AppContext } from "../context.ts";
import { compareLuxHistory, exactLuxHistoryTime, luxHistoryEnd, luxHistoryPath, validLuxSensorId } from "../ha/automation-explanation-lux.ts";
import { automationItemId, explainRetainedRun, summarizeAutomationConfig, summarizeRetainedRuns } from "../ha/automation-trace.ts";
import { canonicalUtc } from "../ha/motion-history.ts";
import { isTraceRunId } from "../ha/trace-commands.ts";

const AUTOMATION_ENTITY = /^automation\.[a-z0-9_]{1,244}$/;
const PATH = "/automation-explanation/:entityId";
const RUN_PATH = `${PATH}/runs/:runId`;
const NOT_FOUND = "This automation is no longer available.";
const NO_ID = "Home Assistant did not provide a unique trace ID for this automation.";
const TRACE_UNAVAILABLE = "Home Assistant did not return usable trace history.";
const RUN_UNAVAILABLE = "This run is no longer available in retained Home Assistant traces.";
const CONDITION_UNAVAILABLE = "This trace did not establish a comparable brightness condition.";

function traceError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "unauthorized" || code === "not_allowed" || code === "forbidden") {
    return "Home Assistant did not grant access to automation traces.";
  }
  if (code === "unknown_command" || code === "not_supported") return "This Home Assistant connection does not offer automation trace access.";
  if (code === "not_found") return RUN_UNAVAILABLE;
  return TRACE_UNAVAILABLE;
}

export function automationExplanationRoutes(ctx: AppContext): Hono {
  const app = new Hono();
  const { ha, rest, reader, redact, clock } = ctx;
  const knownAutomation = async (id: string, fresh = false) => {
    if (!AUTOMATION_ENTITY.test(id) || redact(id) !== id) return null;
    const { read } = await reader.read(fresh);
    if (!Object.hasOwn(read.live.entities, id) || read.live.entities[id].domain !== "automation") return null;
    const itemId = automationItemId(read, id);
    return { h: read.live, redact, itemId: itemId && redact(itemId) === itemId ? itemId : null };
  };

  const loadRun = async (id: string, runId: string, fresh = false) => {
    if (!ha) return { error: "Home Assistant is unavailable.", status: 503 } as const;
    if (!isTraceRunId(runId) || redact(runId) !== runId) return { error: RUN_UNAVAILABLE, status: 404 } as const;
    const automation = await knownAutomation(id, fresh);
    if (!automation) return { error: NOT_FOUND, status: 404 } as const;
    const { itemId } = automation;
    if (!itemId) return { error: NO_ID, status: 404 } as const;
    const scope = { domain: "automation", item_id: itemId };
    const traces = await ha.command<unknown>("trace/list", scope);
    const runs = summarizeRetainedRuns(traces, itemId, automation);
    if (!runs) return { error: TRACE_UNAVAILABLE, status: 502 } as const;
    const summary = runs.find((run) => run.id === runId);
    if (!summary) return { error: RUN_UNAVAILABLE, status: 404 } as const;
    const raw = await ha.command<unknown>("trace/get", { ...scope, run_id: runId });
    const run = explainRetainedRun(raw, itemId, runId, automation);
    const cutoff = isObj(raw) && isObj(raw.timestamp) ? exactLuxHistoryTime(raw.timestamp.start) : null;
    return run && (!fresh || run.startedAt === summary.startedAt) ? { run, h: automation.h, cutoff } : ({ error: TRACE_UNAVAILABLE, status: 502 } as const);
  };

  app.get(PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    if (!ha) return c.json<AutomationExplanationResponse>({ ok: false, error: "Home Assistant is unavailable." }, 503);
    try {
      const automation = await knownAutomation(c.req.param("entityId"));
      if (!automation) return c.json<AutomationExplanationResponse>({ ok: false, error: NOT_FOUND }, 404);
      const { itemId } = automation;
      if (!itemId) return c.json<AutomationExplanationResponse>({ ok: true, configuration: null, history: { kind: "unavailable", reason: NO_ID } });
      const [config, traces] = await Promise.allSettled([
        reader.configs.get("automation", itemId, false),
        ha.command<unknown>("trace/list", { domain: "automation", item_id: itemId }),
      ]);
      const configuration = config.status === "fulfilled" ? summarizeAutomationConfig(config.value, automation) : null;
      const runs = traces.status === "fulfilled" ? summarizeRetainedRuns(traces.value, itemId, automation) : null;
      return c.json<AutomationExplanationResponse>({
        ok: true,
        configuration,
        history: runs
          ? { kind: "retained", runs }
          : { kind: "unavailable", reason: traces.status === "rejected" ? traceError(traces.reason) : TRACE_UNAVAILABLE },
      });
    } catch {
      return c.json<AutomationExplanationResponse>({ ok: false, error: "Taxis could not read this automation from Home Assistant." }, 502);
    }
  });

  app.get(RUN_PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      const result = await loadRun(c.req.param("entityId"), c.req.param("runId"));
      return result.run
        ? c.json<AutomationRunResponse>({ ok: true, run: result.run })
        : c.json<AutomationRunResponse>({ ok: false, error: result.error }, result.status);
    } catch (error) {
      return c.json<AutomationRunResponse>({ ok: false, error: traceError(error) }, (error as { code?: unknown } | null)?.code === "not_found" ? 404 : 502);
    }
  });

  // Limit recorder work to one interactive comparison at a time.
  let comparing = false;
  app.get(`${RUN_PATH}/compare-lux`, async (c) => {
    c.header("Cache-Control", "no-store");
    if (c.req.header("x-taxis-request") !== "1") return c.json<LuxComparisonResponse>({ ok: false, error: "Missing request header." }, 400);
    const { sensor, step, at } = c.req.query();
    const fields = Object.values(c.req.queries());
    if (
      fields.length !== 3 ||
      fields.some((values) => values.length !== 1) ||
      !sensor ||
      !validLuxSensorId(sensor) ||
      redact(sensor) !== sensor ||
      !step ||
      step.length > 255 ||
      !Number.isFinite(canonicalUtc(at ?? ""))
    )
      return c.json<LuxComparisonResponse>({ ok: false, error: "Choose a trace condition and a lux sensor." }, 400);
    if (!ha || !rest) return c.json<LuxComparisonResponse>({ ok: false, error: "Home Assistant history is unavailable." }, 503);
    if (comparing) return c.json<LuxComparisonResponse>({ ok: false, error: "Another brightness comparison is running. Try again shortly." }, 429);

    const stillCurrent = reader.backgroundReadGuard();
    const applyError = { ok: false, error: "Home Assistant settings may be changing. Try again after Apply finishes." } as const;
    if (!stillCurrent) return c.json<LuxComparisonResponse>(applyError, 409);

    comparing = true;
    try {
      const result = await loadRun(c.req.param("entityId"), c.req.param("runId"), true);
      if (!stillCurrent()) return c.json<LuxComparisonResponse>(applyError, 409);
      if (!result.run) return c.json<LuxComparisonResponse>({ ok: false, error: result.error }, result.status);
      const { run, h, cutoff } = result;
      const historyEnd = cutoff && luxHistoryEnd(cutoff, clock());
      const evaluated = run.steps.filter((item) => item.path === step && item.at === at);
      const condition = evaluated[0];
      if (
        evaluated.length !== 1 ||
        condition.kind !== "condition" ||
        !condition.canCompareLux ||
        !condition.reading ||
        !cutoff ||
        !historyEnd ||
        condition.passed === null ||
        run.outcome === "not_triggered" ||
        condition.at < run.startedAt ||
        (run.finishedAt && condition.at > run.finishedAt)
      )
        return c.json<LuxComparisonResponse>({ ok: false, error: CONDITION_UNAVAILABLE }, 404);

      const alternative = Object.hasOwn(h.entities, sensor) ? h.entities[sensor] : undefined;
      if (sensor === condition.entityId || !isLuxSensor(alternative))
        return c.json<LuxComparisonResponse>({ ok: false, error: "Choose a different available lux sensor." }, 404);

      // Move the existing half-hour window forward by at most one second.
      // Keep later updates separate from the strict pre-run baseline.
      const history = await rest.request("GET", luxHistoryPath(sensor, historyEnd)).catch(() => null);
      if (!stillCurrent()) return c.json<LuxComparisonResponse>(applyError, 409);
      let comparison: LuxHistoryComparison;
      if (history?.status === 413 || history?.status === 206) comparison = { kind: "history-limited" };
      else if (history?.status !== 200) comparison = { kind: "history-unavailable" };
      else comparison = compareLuxHistory(history.body, sensor, cutoff, condition.reading, condition.passed, historyEnd);
      return c.json<LuxComparisonResponse>({ ok: true, comparison });
    } catch (error) {
      return c.json<LuxComparisonResponse>({ ok: false, error: traceError(error) }, (error as { code?: unknown } | null)?.code === "not_found" ? 404 : 502);
    } finally {
      comparing = false;
    }
  });

  return app;
}
