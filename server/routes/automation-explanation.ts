import { Hono } from "hono";

import type { AutomationExplanationResponse, AutomationRunResponse } from "../../shared/automation-explanation.ts";
import type { AppContext } from "../context.ts";
import { automationItemId, explainRetainedRun, summarizeAutomationConfig, summarizeRetainedRuns } from "../ha/automation-trace.ts";
import { isTraceRunId } from "../ha/trace-commands.ts";

const AUTOMATION_ENTITY = /^automation\.[a-z0-9_]{1,244}$/;
const PATH = "/automation-explanation/:entityId";
const NOT_FOUND = "This automation is no longer available.";
const NO_ID = "Home Assistant did not provide a unique trace ID for this automation.";
const TRACE_UNAVAILABLE = "Home Assistant did not return usable trace history.";
const RUN_UNAVAILABLE = "This run is no longer available in retained Home Assistant traces.";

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
  const { ha, reader, redact } = ctx;
  const knownAutomation = async (id: string) => {
    if (!AUTOMATION_ENTITY.test(id) || redact(id) !== id) return null;
    const { read } = await reader.read(false);
    if (!Object.hasOwn(read.live.entities, id) || read.live.entities[id].domain !== "automation") return null;
    const itemId = automationItemId(read, id);
    return { h: read.live, redact, itemId: itemId && redact(itemId) === itemId ? itemId : null };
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

  app.get(`${PATH}/runs/:runId`, async (c) => {
    c.header("Cache-Control", "no-store");
    if (!ha) return c.json<AutomationRunResponse>({ ok: false, error: "Home Assistant is unavailable." }, 503);
    const runId = c.req.param("runId");
    if (!isTraceRunId(runId) || redact(runId) !== runId) return c.json<AutomationRunResponse>({ ok: false, error: RUN_UNAVAILABLE }, 404);
    try {
      const automation = await knownAutomation(c.req.param("entityId"));
      if (!automation) return c.json<AutomationRunResponse>({ ok: false, error: NOT_FOUND }, 404);
      const { itemId } = automation;
      if (!itemId) return c.json<AutomationRunResponse>({ ok: false, error: NO_ID }, 404);
      const scope = { domain: "automation", item_id: itemId };
      const traces = await ha.command<unknown>("trace/list", scope);
      const runs = summarizeRetainedRuns(traces, itemId, automation);
      if (!runs) return c.json<AutomationRunResponse>({ ok: false, error: TRACE_UNAVAILABLE }, 502);
      if (!runs.some((run) => run.id === runId)) return c.json<AutomationRunResponse>({ ok: false, error: RUN_UNAVAILABLE }, 404);
      const raw = await ha.command<unknown>("trace/get", { ...scope, run_id: runId });
      const run = explainRetainedRun(raw, itemId, runId, automation);
      return run ? c.json<AutomationRunResponse>({ ok: true, run }) : c.json<AutomationRunResponse>({ ok: false, error: TRACE_UNAVAILABLE }, 502);
    } catch (error) {
      return c.json<AutomationRunResponse>({ ok: false, error: traceError(error) }, (error as { code?: unknown } | null)?.code === "not_found" ? 404 : 502);
    }
  });

  return app;
}
