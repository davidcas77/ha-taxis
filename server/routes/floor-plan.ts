import { Hono } from "hono";
import { buttonRecord as record } from "../../shared/buttons.ts";
import {
  NEON_PLAN_ID,
  parseNeonBuilding,
  type NeonPlanChoice,
  type NeonPlanChoicesResponse,
  type NeonPlanReadResponse,
  type NightRouteRule,
  type NightRouteRulesResponse,
} from "../../shared/floor-plan.ts";
import type { AppContext } from "../context.ts";

const relatedEntity = /^[\p{L}\p{N}_]+\.[\p{L}\p{N}_]+$/u;
const automationId = /^automation\.[\p{L}\p{N}_]+$/u;
const ruleFields = { contact: "binary_sensor", motion: "binary_sensor", illuminance: "sensor", strip: "light" };
const isRevision = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function readPlanChoices(result: unknown): NeonPlanChoice[] {
  if (!record(result) || !Array.isArray(result.plans) || result.plans.length > 100) throw new Error("Invalid plans list");
  const seen = new Set<string>();
  return result.plans.map((plan) => {
    if (!record(plan) || typeof plan.id !== "string" || !NEON_PLAN_ID.test(plan.id) || !isRevision(plan.revision) || seen.has(plan.id))
      throw new Error("Invalid plan entry");
    if (plan.name !== null && (typeof plan.name !== "string" || plan.name.length > 255 || /[\x00-\x1f\x7f]/.test(plan.name)))
      throw new Error("Invalid plan name");
    seen.add(plan.id);
    return { id: plan.id, name: plan.name, revision: plan.revision };
  });
}

// NeonPlan releases weekly, so accept 4.1.2 and any later 4.x. The real format contract is
// building.version 1 and the strict parser, which refuse anything else.
function isSupportedVersion(version: unknown): version is string {
  const match = typeof version === "string" ? /^4\.(\d+)\.(\d+)$/.exec(version) : null;
  return match !== null && (Number(match[1]) > 1 || (Number(match[1]) === 1 && Number(match[2]) >= 2));
}

// The NeonPlan read protocol is unchanged since 4.1.2. Build fresh response objects so plan variables,
// materials, images, packs and other fields never leave Home Assistant's read path.
export function floorPlanRoutes({ ha }: Pick<AppContext, "ha">): Hono {
  const app = new Hono();
  app.use("/floor-plan/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });

  app.get("/floor-plan/plans", async (c) => {
    if (Object.keys(c.req.queries()).length) return c.json<NeonPlanChoicesResponse>({ ok: false, error: "Unexpected plan list parameters." }, 400);
    if (!ha) return c.json<NeonPlanChoicesResponse>({ ok: false, error: "Home Assistant is unavailable. You can import an export." }, 503);
    try {
      const result = await ha.command<unknown>("neonplan3d/plans/list");
      return c.json<NeonPlanChoicesResponse>({ ok: true, plans: readPlanChoices(result) });
    } catch {
      return c.json<NeonPlanChoicesResponse>({ ok: false, error: "NeonPlan’s plan list is unavailable. Check the integration or import an export." }, 502);
    }
  });

  app.get("/floor-plan/plans/:plan", async (c) => {
    const plan = c.req.param("plan");
    if (!NEON_PLAN_ID.test(plan) || Object.keys(c.req.queries()).length)
      return c.json<NeonPlanReadResponse>({ ok: false, error: "Choose a valid NeonPlan ID." }, 400);
    if (!ha) return c.json<NeonPlanReadResponse>({ ok: false, error: "Home Assistant is unavailable. You can import an export." }, 503);
    try {
      const result = await ha.command<unknown>("neonplan3d/building/get", { plan });
      if (!record(result) || result.plan !== plan || !isRevision(result.revision))
        return c.json<NeonPlanReadResponse>({ ok: false, error: "NeonPlan returned a plan with unexpected metadata." }, 502);
      if (!isSupportedVersion(result.version))
        return c.json<NeonPlanReadResponse>(
          { ok: false, error: "This reader supports NeonPlan 4.1.2 and later 4.x releases. You can import a supported JSON export." },
          502,
        );
      return c.json<NeonPlanReadResponse>({
        ok: true,
        snapshot: { id: plan, version: result.version, plan: parseNeonBuilding(result.building, null, String(result.revision)) },
      });
    } catch {
      return c.json<NeonPlanReadResponse>({ ok: false, error: "NeonPlan could not return a readable plan. You can import a supported JSON export." }, 502);
    }
  });

  app.get("/floor-plan/night-route-rules", async (c) => {
    const params = c.req.queries();
    const ids: string[] = [];
    if (Object.keys(params).some((field) => !Object.hasOwn(ruleFields, field)))
      return c.json<NightRouteRulesResponse>({ ok: false, error: "Unexpected night route parameters." }, 400);
    for (const [field, domain] of Object.entries(ruleFields)) {
      const values = params[field];
      if (!values && (field === "motion" || field === "illuminance")) continue;
      const id = values?.[0];
      if (values?.length !== 1 || !id || id.length > 255 || !id.startsWith(domain + ".") || !relatedEntity.test(id) || ids.includes(id))
        return c.json<NightRouteRulesResponse>({ ok: false, error: "Night route entity links are invalid." }, 400);
      ids.push(id);
    }
    if (!ha) return c.json<NightRouteRulesResponse>({ ok: false, error: "Home Assistant is unavailable." }, 503);
    try {
      const related = await Promise.all(ids.map((id) => ha.command<unknown>("search/related", { item_type: "entity", item_id: id })));
      const rules = new Map<string, NightRouteRule>();
      let truncated = false;
      for (const [index, result] of related.entries()) {
        if (!record(result) || (result.automation !== undefined && !Array.isArray(result.automation))) throw new Error("Invalid related automation list");
        if (!Array.isArray(result.automation)) continue;
        truncated ||= result.automation.length > 100;
        for (const id of result.automation.slice(0, 100)) {
          if (typeof id !== "string" || id.length > 255 || !automationId.test(id)) throw new Error("Invalid related automation ID");
          const rule = rules.get(id) ?? { id, relatedTo: [] };
          if (!rule.relatedTo.includes(ids[index])) rule.relatedTo.push(ids[index]);
          rules.set(id, rule);
        }
      }
      return c.json<NightRouteRulesResponse>({ ok: true, rules: [...rules.values()].slice(0, 30), truncated: truncated || rules.size > 30 });
    } catch {
      return c.json<NightRouteRulesResponse>({ ok: false, error: "Home Assistant did not provide existing automation relationships." }, 502);
    }
  });

  return app;
}
