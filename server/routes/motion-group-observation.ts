import { Hono } from "hono";
import {
  DEFAULT_MOTION_WINDOW_MS,
  MAX_MOTION_MEMBERS,
  MAX_MOTION_WINDOW_MS,
  isMotionGroup,
  type CurrentIssue,
  type MotionGroupObservationResponse,
} from "../../shared/motion-group-observation.ts";
import type { EntityItem } from "../../shared/types.ts";
import type { AppContext } from "../context.ts";
import { canonicalUtc, motionHistoryPath, validMotionEntityId } from "../ha/motion-history.ts";
import { observeMotionGroup } from "../health/motion-group-observation.ts";

type Observation = Extract<MotionGroupObservationResponse, { ok: true }>["observation"];
type Context = Pick<AppContext, "ha" | "rest" | "notConfigured" | "clock" | "redact"> & {
  reader: Pick<AppContext["reader"], "read" | "backgroundReadGuard">;
};

function currentIssue(entity: EntityItem | undefined): CurrentIssue["reason"] | null {
  if (!entity) return "missing";
  if (entity.domain !== "binary_sensor") return "not-binary";
  if (entity.disabled) return "disabled";
  if (entity.restored) return "unknown-state";
  if (entity.state === "unavailable") return "unavailable";
  return entity.state === "on" || entity.state === "off" ? null : "unknown-state";
}

export function motionGroupObservationRoutes(ctx: Context) {
  const app = new Hono();
  // An on-demand check already in progress owns the registry and recorder read.
  let busy = false;
  app.get("/health/motion-group-observation/:entityId", async (c) => {
    c.header("Cache-Control", "no-store");
    if (c.req.header("x-taxis-request") !== "1") return c.json<MotionGroupObservationResponse>({ ok: false, error: "Missing request header." }, 400);
    const groupId = c.req.param("entityId");
    if (!validMotionEntityId(groupId) || ctx.redact(groupId) !== groupId) {
      return c.json<MotionGroupObservationResponse>({ ok: false, error: "Choose an existing motion group." }, 400);
    }
    if (!ctx.ha || !ctx.rest) return c.json<MotionGroupObservationResponse>({ ok: false, error: ctx.notConfigured }, 503);

    const untilMs = ctx.clock();
    const query = c.req.queries();
    const from = c.req.query("from");
    const fromMs = from === undefined ? untilMs - DEFAULT_MOTION_WINDOW_MS : canonicalUtc(from);
    const span = untilMs - fromMs;
    if (Object.entries(query).some(([field, entries]) => field !== "from" || entries.length !== 1) || !(span > 0 && span <= MAX_MOTION_WINDOW_MS)) {
      return c.json<MotionGroupObservationResponse>({ ok: false, error: "Choose a start time within the last two hours." }, 400);
    }
    if (busy) return c.json<MotionGroupObservationResponse>({ ok: false, error: "Another history check is running. Try again shortly." }, 429);

    const stillCurrent = ctx.reader.backgroundReadGuard();
    const duringApply = { ok: false, error: "Group settings may be changing. Check history again after Apply finishes." } as const;
    if (!stillCurrent) return c.json<MotionGroupObservationResponse>(duringApply, 409);

    busy = true;
    try {
      const { read } = await ctx.reader.read(true);
      if (!stillCurrent()) return c.json<MotionGroupObservationResponse>(duringApply, 409);
      const { live } = read;
      const group = Object.hasOwn(live.entities, groupId) ? live.entities[groupId] : undefined;
      if (!group || !isMotionGroup(group, live)) {
        return c.json<MotionGroupObservationResponse>({ ok: false, error: "This motion group is no longer available." }, 404);
      }

      const windowStart = new Date(fromMs).toISOString();
      const windowEnd = new Date(untilMs).toISOString();
      const reply = (observation: Observation) => c.json<MotionGroupObservationResponse>({ ok: true, from: windowStart, until: windowEnd, observation });
      if (!group.members.length || group.members.includes(groupId) || new Set(group.members).size !== group.members.length) {
        return reply({ kind: "membership-unknown" });
      }
      if (group.members.length > MAX_MOTION_MEMBERS) return reply({ kind: "too-many-members" });
      const ids = [groupId, ...group.members];
      if (ids.some((id) => !validMotionEntityId(id) || ctx.redact(id) !== id)) return reply({ kind: "membership-unknown" });
      const issues = ids.flatMap((id) => {
        const reason = currentIssue(Object.hasOwn(live.entities, id) ? live.entities[id] : undefined);
        return reason ? [{ entityId: id, reason }] : [];
      });
      if (issues.length) return reply({ kind: "current-issues", issues });

      const readHistory = await ctx.rest.request("GET", motionHistoryPath(ids, windowStart, windowEnd)).catch(() => null);
      if (!stillCurrent()) return c.json<MotionGroupObservationResponse>(duringApply, 409);
      if (readHistory?.status === 413) return reply({ kind: "history-limited" });
      if (readHistory?.status !== 200) return reply({ kind: "history-unavailable" });
      return reply(observeMotionGroup(readHistory.body, ids, fromMs, untilMs));
    } catch {
      return c.json<MotionGroupObservationResponse>({ ok: false, error: "Home Assistant could not verify the current motion group." }, 502);
    } finally {
      busy = false;
    }
  });
  return app;
}
