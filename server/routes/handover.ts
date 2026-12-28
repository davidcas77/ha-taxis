import { Hono } from "hono";

import { isDraftId } from "../../shared/automation-drafts.ts";
import { handoverKey, handoverRows, searchTargets, type HandoverActionResponse, type HandoverResponse, type HandoverRow } from "../../shared/handover.ts";
import { goLive, handBack, type HandoverIO, type HandoverResult } from "../changes/handover.ts";
import type { AppContext } from "../context.ts";
import { READS } from "../ha/registry.ts";
import { healthSnapshot } from "../health/assemble.ts";
import { searchRelated } from "../references/find.ts";
import { mapLimit } from "../references/snapshot.ts";

// "Go live" (docs/design/go-live.md).
//
//   GET  /api/handover   the rows. Read-only.
//   POST /api/handover   { action: "go-live", automationId, standDown, token }
//                        { action: "hand-back", automationId }
//
// A POST takes the Apply lock and works out the row again from a fresh read before
// it switches anything. It only switches automations on and off; no config is written.

const MAX_STAND_DOWN = 50;
const BUSY = "Changes are already being applied. Try again in a moment.";

type Body = { action: "go-live"; automationId: string; standDown: string[]; token: string } | { action: "hand-back"; automationId: string };

function readBody(input: unknown): Body | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const b = input as Record<string, unknown>;
  const keys = Object.keys(b).sort().join();
  if (typeof b.automationId !== "string" || !/^taxis_(?!buttons_)[A-Za-z0-9_-]{1,249}$/.test(b.automationId) || isDraftId(b.automationId)) return null;
  if (b.action === "hand-back") return keys === "action,automationId" ? { action: "hand-back", automationId: b.automationId } : null;
  if (b.action !== "go-live" || keys !== "action,automationId,standDown,token") return null;
  const { standDown, token } = b;
  if (typeof token !== "string" || token.length === 0 || token.length > 64) return null;
  if (!Array.isArray(standDown) || standDown.length > MAX_STAND_DOWN || new Set(standDown).size !== standDown.length) return null;
  // A config id (in YAML it can be any text), or the entity id of an automation that has none.
  // Whether it is one the row lists is the real check.
  if (!standDown.every((id): id is string => typeof id === "string" && /^[^\x00-\x1f\x7f]{1,255}$/.test(id))) return null;
  return { action: "go-live", automationId: b.automationId, standDown, token };
}

export function handoverRoutes(ctx: AppContext): Hono {
  const { reader, settings, changes, ha, rest, target } = ctx;
  const app = new Hono();

  // search/related answers, kept as long as the read they were asked about.
  const answers = new WeakMap<object, { related: Record<string, string[]>; failed: boolean }>();

  // `known`: configs already read, when nothing since can have changed them.
  async function gather(refresh: boolean, known?: Awaited<ReturnType<typeof reader.references>>) {
    const { read } = await reader.read(refresh);
    const references = known ?? (await reader.references(read, refresh));
    const input = {
      snapshot: healthSnapshot(read.raw, read.live, references, null),
      inventory: settings.inventory(),
      naming: settings.naming(),
      parameters: settings.parameters(),
      changes: changes.list(),
      now: ctx.clock(),
    };
    const kept = answers.get(read) ?? { related: {}, failed: false };
    answers.set(read, kept);
    const { related } = kept;
    // A failed one is not kept, so the next read of the rows asks again.
    const unanswered: string[] = [];
    const unasked = searchTargets(input).filter((id) => !Object.hasOwn(related, id));
    await mapLimit(unasked, 6, async (id) => {
      try {
        const found = await searchRelated(ha!, id);
        related[id] = [...(found.automation ?? []), ...(found.script ?? []), ...(found.scene ?? [])];
      } catch (e) {
        unanswered.push(id);
        if (!kept.failed) ctx.logger.warn(`Asking Home Assistant what uses ${id} failed: ${ctx.errorText(e)}`);
        kept.failed = true;
      }
    });
    return { rows: handoverRows({ ...input, records: settings.handovers(), related, unanswered }), fetchedAt: read.live.fetchedAt, references };
  }

  app.get("/handover", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!ha || !rest || !target.ok) return c.json<HandoverResponse>({ ok: false, error: ctx.notConfigured }, 503);
    try {
      const { rows, fetchedAt } = await gather(c.req.query("refresh") === "1");
      return c.json<HandoverResponse>({ ok: true, rows, fetchedAt });
    } catch (e) {
      ctx.logger.error("Reading the hand-over failed", ctx.errorText(e));
      return c.json<HandoverResponse>({ ok: false, error: ctx.errorText(e) }, 502);
    }
  });

  app.post("/handover", async (c) => {
    const no = (error: string, status: 400 | 404 | 409 | 502 | 503) => c.json<HandoverActionResponse>({ ok: false, error }, status);
    if (!ha?.act || !rest || !target.ok) return no(ctx.notConfigured, 503);
    const act = ha.act.bind(ha);
    const body = readBody(await c.req.json().catch(() => null));
    if (!body) return no("The request wasn't readable.", 400);
    if (!reader.tryBeginApply()) return no(BUSY, 409);

    const io: HandoverIO = {
      ha: { act },
      readFresh: (scope) => reader.readParts(scope ?? READS.states),
      records: { all: () => settings.handovers(), save: (records) => settings.saveHandovers(records) },
    };
    let wrote = false;
    try {
      const { rows, references } = await gather(true);
      const row = rows.find((r) => r.automationId === body.automationId);
      if (!row) return no("Taxis has no automation with that id any more. Reload the page.", 404);
      const record = settings.handovers().find((r) => r.automationId === row.automationId) ?? null;

      let run: () => Promise<HandoverResult>;
      if (body.action === "hand-back") {
        if (!record && row.status !== "live") return no("This automation isn't live, so there is nothing to hand back.", 409);
        run = () => handBack(io, { id: row.automationId, name: row.name }, record);
      } else {
        if (row.token !== body.token) return no("Something changed since you reviewed this. Review it again.", 409);
        // Switched on by hand (live, no record) it may still go live, to switch the others off.
        const byHand = row.status === "live" && !record;
        if (row.status === "live" && !byHand) return no("This automation is already live.", 409);
        if (row.status === "interrupted") return no("An earlier hand-over was interrupted. Hand it back first.", 409);
        if (row.status === "blocked" || (byHand && row.blockers.length > 0)) return no(row.blockers[0], 409);
        const listed = new Map(row.others.filter((o) => o.match !== "button").map((o) => [handoverKey(o), o]));
        if (!body.standDown.every((id) => listed.has(id) && !id.startsWith("taxis_")))
          return no("Taxis can't switch off one of the chosen automations. Review it again.", 400);
        if (byHand && !body.standDown.some((id) => listed.get(id)!.state === "on"))
          return no("This automation is already on. Choose at least one of your automations to switch off.", 409);
        const heldElsewhere = settings.handovers().flatMap((r) => r.stoodDown);
        const held = row.others.flatMap((o) => (o.state === "off" ? heldElsewhere.filter((e) => e.id === handoverKey(o)).slice(0, 1) : []));
        run = () =>
          goLive(io, {
            taxis: { id: row.automationId, name: row.name },
            switchOff: body.standDown.filter((id) => listed.get(id)!.state === "on").map((id) => ({ id, name: listed.get(id)!.name })),
            held,
            at: new Date(ctx.clock()).toISOString(),
          });
      }

      wrote = true;
      const result = await run();
      for (const s of result.steps) (s.ok ? ctx.logger.info : ctx.logger.error).call(ctx.logger, `${body.action} ${s.id} ${s.to}: ${s.message}`);

      let after: HandoverRow | null = null;
      wrote = false;
      try {
        // Switching changes no config: read the registries and states again, and keep the configs.
        await reader.read(true);
        after = (await gather(false, references)).rows.find((r) => r.automationId === row.automationId) ?? null;
      } catch (e) {
        reader.invalidate();
        ctx.logger.warn(`Reading Home Assistant after the hand-over failed: ${ctx.errorText(e)}`);
      }
      return result.ok
        ? c.json<HandoverActionResponse>({ ok: true, steps: result.steps, row: after })
        : c.json<HandoverActionResponse>({ ok: false, error: result.error!, steps: result.steps, done: result.done }, 502);
    } catch (e) {
      ctx.logger.error("The hand-over failed", ctx.errorText(e));
      if (wrote) reader.invalidate();
      return no(ctx.errorText(e), 502);
    } finally {
      reader.endApply();
    }
  });

  return app;
}
