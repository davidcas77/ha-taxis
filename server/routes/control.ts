import { Hono } from "hono";

import { CONTROL_INTENTS, controlCalls, type ControlEntity, type ControlRequest, type ControlResponse } from "../../shared/control.ts";
import { isDraftId } from "../../shared/automation-drafts.ts";
import type { AppContext } from "../context.ts";
import type { Read } from "../ha/reader.ts";
import { SlowService, Unreachable } from "../ha/socket.ts";

// POST /api/control   { intent: "on" | "off", entityIds }
//
// Someone switched automations on or off. The intent is turned into a service
// call from the server's own read of each entity (shared/control.ts). No Apply
// lock and no wait for a full read: the last one will do, however old, and only
// when it refuses is a fresh one made. Switching on is the exception (see below).
// The read cache is kept; the live stream shows states.

const MAX_ENTITIES = 500;
const MAX_IN_FLIGHT = 20;
const KEYS = new Set(["intent", "entityIds"]);
const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const UNREACHABLE = "Home Assistant isn't answering. Try again in a moment.";
// The call had gone out, so trying again could do it twice.
const DROPPED = "The connection to Home Assistant dropped. It may still have happened: check before you try again.";

function readBody(input: unknown): ControlRequest | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const b = input as Record<string, unknown>;
  if (!Object.keys(b).every((k) => KEYS.has(k))) return null;
  const { intent, entityIds } = b;
  if (!CONTROL_INTENTS.some((i) => i === intent)) return null;
  if (!Array.isArray(entityIds) || entityIds.length === 0 || entityIds.length > MAX_ENTITIES || new Set(entityIds).size !== entityIds.length) return null;
  if (!entityIds.every((id) => typeof id === "string" && id.length <= 255 && ENTITY_ID.test(id))) return null;
  return b as ControlRequest;
}

// What the server itself knows about each entity asked for.
function lookUp(read: Read, ids: string[]): Record<string, ControlEntity> {
  const known = read.live.entities;
  return Object.fromEntries(ids.filter((id) => Object.hasOwn(known, id)).map((id) => [id, { domain: known[id].domain, disabled: known[id].disabled }]));
}

export function controlRoutes(ctx: AppContext): Hono {
  const { reader, ha, target } = ctx;
  const app = new Hono();
  let inFlight = 0;

  app.post("/control", async (c) => {
    const no = (error: string, status: 400 | 429 | 502 | 503) => c.json<ControlResponse>({ ok: false, error }, status);
    if (!ha?.act || !target.ok) return no(ctx.notConfigured, 503);
    const act = ha.act.bind(ha);
    if (inFlight >= MAX_IN_FLIGHT) return no("Too many requests at once. Try again in a moment.", 429);
    inFlight += 1;
    try {
      const body = readBody(await c.req.json().catch(() => null));
      if (!body) return no("The request wasn't readable.", 400);

      const planWith = (read: Read) => ({ plan: controlCalls(body, lookUp(read, body.entityIds)), live: read.live.entities });
      // An automation made from a description is switched on only through Changes
      // (docs/design/automation-drafts.md), so one installed a moment ago must
      // count: switching any automation on is judged from a read made now.
      const startsAutomation = body.intent === "on" && body.entityIds.some((id) => id.startsWith("automation."));
      const recent = startsAutomation ? await reader.read(true) : null;
      const known = recent ? recent.read : reader.lastRead();
      let made = known && planWith(known);
      // Nothing read yet, or an earlier read says no: look once, then decide.
      if (!made || (!made.plan.ok && recent?.cached !== false)) made = planWith((await reader.read(true)).read);
      const { plan, live } = made;
      // By the automation's own config id: its entity id can be anything.
      if (startsAutomation && body.entityIds.some((id) => Object.hasOwn(live, id) && isDraftId(live[id].automationId)))
        return no("One of these was made from a description. Switch it on under Automations, Describe.", 400);
      if (!plan.ok) return no(plan.error, 400);

      ctx.logger.info(`Control: ${body.intent}, ${body.entityIds.length} automations`);
      const results = await Promise.allSettled(plan.calls.map((call) => act(call)));
      let failed = 0;
      let slow = 0;
      let reason = "";
      let dropped = 0;
      results.forEach((result, i) => {
        if (result.status !== "rejected") return;
        if (result.reason instanceof SlowService) slow += plan.calls[i].entityIds.length;
        else if (result.reason instanceof Unreachable && "sent" in result.reason) dropped += plan.calls[i].entityIds.length;
        else {
          failed += plan.calls[i].entityIds.length;
          reason ||= ctx.errorText(result.reason);
        }
      });
      if (failed || slow || dropped) {
        // One device is called by its name; several are counted.
        const one = body.entityIds.length === 1;
        const of = (n: number) => (one ? live[body.entityIds[0]].name : `${n} of ${body.entityIds.length} automations`);
        const error = [
          ...(failed ? [`${of(failed)} didn't respond. Home Assistant said: ${reason}`] : []),
          ...(slow ? [`${of(slow)} ${one ? "is" : "are"} taking long. It may still happen.`] : []),
          ...(dropped ? [`${of(dropped)}: ${DROPPED.charAt(0).toLowerCase()}${DROPPED.slice(1)}`] : []),
        ].join(" ");
        ctx.logger.error("A control failed", error || DROPPED);
        // One sentence only when the connection took every call.
        const lost = results.every((result) => result.status === "rejected" && result.reason instanceof Unreachable);
        return no(lost ? (dropped ? DROPPED : UNREACHABLE) : error, 502);
      }
      return c.json<ControlResponse>({ ok: true });
    } catch (e) {
      ctx.logger.error("A control failed", ctx.errorText(e));
      return no(e instanceof Unreachable ? UNREACHABLE : ctx.errorText(e), 502);
    } finally {
      inFlight -= 1;
    }
  });

  return app;
}
