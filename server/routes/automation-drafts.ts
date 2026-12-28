// "Automation from a description" (docs/design/automation-drafts.md, "API").
//
//   POST /api/automation-drafts/context  what would be sent. No provider call.
//   POST /api/automation-drafts          one paid provider call, checked into a draft.
//   GET  /api/automation-drafts          the installed drafts, and those in Changes.
//
// Nothing here writes to Home Assistant or adds to Changes. The description, the
// answer and entity names are never logged.

import { randomBytes } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";

import { costUsd, priceFor, strongReady } from "../../shared/ai.ts";
import type {
  DraftContextResponse,
  DraftResponse,
  DraftWarnings,
  InstalledDraftItem,
  InstalledDraftsResponse,
  PendingDraft,
} from "../../shared/automation-draft-api.ts";
import { draftLoop, draftStarts, loopRefusal, type AutomationLinks } from "../../shared/automation-draft-loop.ts";
import {
  chosenCoverClass,
  draftContextError,
  draftEntities,
  draftShapeError,
  draftWords,
  installedDraft,
  isDraftId,
  withMembers,
  type AutomationDraft,
} from "../../shared/automation-drafts.ts";
import type { Change, Hierarchy } from "../../shared/types.ts";
import { draftPrompt, draftRequestInput, draftRequestShape, readDraftAnswer } from "../ai/automation-draft.ts";
import { AiError } from "../ai/types.ts";
import { buttonHash } from "../buttons/identity.ts";
import {
  draftAutomations,
  draftHash,
  draftHouse,
  readCoverClasses,
  readDraftServices,
  type CoverClasses,
  type DraftData,
} from "../changes/automation-drafts.ts";
import type { AppContext } from "../context.ts";
import type { Read } from "../ha/reader.ts";
import { mapLimit } from "../references/snapshot.ts";

const COOLDOWN_MS = 5_000;
const MAX_OUTPUT = 4096;

type DraftContext = Pick<AppContext, "reader" | "changes" | "ha" | "rest" | "target" | "redact" | "errorText" | "logger" | "clock" | "notConfigured"> & {
  ai: Pick<AppContext["ai"], "complete">;
  aiLedger: Pick<AppContext["aiLedger"], "spentThisMonth">;
  settings: Pick<AppContext["settings"], "ai" | "aiKey" | "inventory" | "naming" | "parameters">;
};

const stateOf = (state: string | null): InstalledDraftItem["state"] => (state === "on" || state === "off" ? state : "unavailable");
const membersOf = (h: Hierarchy) => (id: string) => (Object.hasOwn(h.entities, id) ? h.entities[id].members : []);
const nameOf = (h: Hierarchy) => (id: string) => (Object.hasOwn(h.entities, id) ? h.entities[id].name : id);
const wordsOf = (draft: AutomationDraft, h: Hierarchy, covers: CoverClasses) =>
  draftWords(draft, nameOf(h), (id) => chosenCoverClass({ coverClasses: covers[id] }));

function alsoControlled(id: string, draft: AutomationDraft, automations: readonly AutomationLinks[], h: Hierarchy): string[] {
  const expand = (ids: readonly string[]) => ids.flatMap((x) => [...withMembers(x, membersOf(h))]);
  const targets = new Set(expand(draftEntities(draft).targets));
  const same = automations.filter((a) => a.id !== id && a.on && expand(a.controls).some((x) => targets.has(x)));
  return [...new Set(same.map((a) => a.name))].sort((a, b) => a.localeCompare(b));
}

// The draft changes waiting in Changes that are well formed.
const waitingDrafts = (changes: readonly Change[]) =>
  changes.flatMap((c) =>
    c.kind === "automation" && c.after.draft && !draftShapeError(c.after.draft)
      ? [{ changeId: c.id, id: c.targetId, draft: c.after.draft as AutomationDraft }]
      : [],
  );

export function automationDraftRoutes(ctx: DraftContext) {
  const { reader, settings, changes, ha, rest, target, ai, aiLedger, clock, logger } = ctx;
  const app = new Hono();
  let pending = false;
  let lastStarted = -Infinity;

  const aiReady = () => {
    const config = settings.ai();
    return strongReady(config, Boolean(settings.aiKey(config.provider)));
  };

  async function data(read: Read, force: boolean): Promise<DraftData> {
    const { items } = await reader.references(read, force);
    return {
      inventory: settings.inventory(),
      naming: settings.naming(),
      parameters: settings.parameters(),
      raw: read.raw,
      hierarchy: read.live,
      items,
      changes: changes.list(),
    };
  }

  const limit = bodyLimit({ maxSize: 8192 });
  const noStore = async (c: Context, next: () => Promise<void>) => {
    c.header("Cache-Control", "no-store");
    await next();
  };

  // The request and the two strings made from it, or the answer refusing it.
  async function prepare(c: Context, force: boolean) {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!ha || !rest || !target.ok) return { no: c.json({ ok: false as const, error: ctx.notConfigured }, 503) };
    const unreadable = () => ({ no: c.json({ ok: false as const, error: "Write 1 to 500 characters and choose 1 to 3 rooms." }, 400) });
    // What needs no house first: a malformed request costs no read.
    if (!draftRequestShape(body)) return unreadable();
    let read: Read;
    try {
      ({ read } = await reader.read(force));
    } catch (e) {
      logger.error("Reading Home Assistant for a draft failed", ctx.errorText(e));
      return { no: c.json({ ok: false as const, error: ctx.errorText(e) }, 502) };
    }
    const input = draftRequestInput(body, read.live.areas);
    if (!input) return unreadable();
    const prompt = draftPrompt({ description: input.description, rooms: input.areaIds, entities: read.live.entities }, ctx.redact);
    const fingerprint = buttonHash({ system: prompt.system, content: prompt.content });
    return { body: body!, prompt, fingerprint };
  }

  app.post("/automation-drafts/context", noStore, limit, async (c) => {
    const made = await prepare(c, false);
    if (made.no) return made.no;
    const { system, content, sentIds, leftOut } = made.prompt;
    return c.json<DraftContextResponse>({
      ok: true,
      system,
      content,
      sent: sentIds.size,
      leftOut,
      fingerprint: made.fingerprint,
      aiReady: aiReady(),
    });
  });

  // The draft against the house as it is now, after the paid call.
  async function judge(draft: AutomationDraft): Promise<DraftResponse> {
    const refused = (reason: string): DraftResponse => ({ ok: true, status: "refused", by: "taxis", reason });
    const { read } = await reader.read(true);
    const now = await data(read, true);
    const covers = await readCoverClasses(ha!, [draft]);
    const house = draftHouse(now, await readDraftServices(ha!), covers);
    const bad = draftContextError(draft, house);
    if (bad) return refused(bad);
    const id = `taxis_draft_${randomBytes(8).toString("hex")}`;
    const automations = draftAutomations(now);
    const members = membersOf(read.live);
    const { loop, unreadable } = draftLoop({ id, draft, automations, queued: waitingDrafts(now.changes), members });
    if (loop?.refused) {
      const { message, note } = loopRefusal(loop.names, automations);
      return refused(note ? `${message} ${note}` : message);
    }
    const used = draftEntities(draft);
    const warnings: DraftWarnings = {
      alsoControlled: alsoControlled(id, draft, automations, read.live),
      starts: draftStarts({ id, draft, automations, members }),
      loopWhenOn: loop?.names ?? [],
      unreadable,
      unavailable: [...new Set([...used.triggers, ...used.conditions, ...used.targets])]
        .filter((x) => ["unavailable", "unknown"].includes(read.live.entities[x].state ?? "unknown"))
        .map((entityId) => ({ entityId, name: read.live.entities[entityId].name })),
      numericRecovery: draft.triggers.some((t) => t.type === "numeric_state"),
    };
    return {
      ok: true,
      status: "drafted",
      automationId: id,
      draft,
      words: wordsOf(draft, read.live, covers),
      change: { kind: "automation", op: "create", fields: { automation_id: id, alias: draft.alias, draft } },
      warnings,
    };
  }

  app.post("/automation-drafts", noStore, limit, async (c) => {
    const made = await prepare(c, true);
    if (made.no) return made.no;
    if (made.body.fingerprint !== made.fingerprint)
      return c.json<DraftResponse>({ ok: false, error: "What would be sent has changed. Look at it again, then make the draft." }, 409);
    const answer = (r: DraftResponse) => c.json<DraftResponse>(r);
    const { system, content, sentIds } = made.prompt;
    if (!sentIds.size) return answer({ ok: true, status: "refused", by: "taxis", reason: "These rooms have no entity a draft can use." });

    if (!aiReady()) return answer({ ok: true, status: "setup" });
    const config = settings.ai();
    const usage = { input: Buffer.byteLength(system) + Buffer.byteLength(content) + 128, output: Math.min(MAX_OUTPUT, config.maxOutputTokens) };
    const price = priceFor(config, config.provider, config.models.strong, usage.input);
    if (!price) return answer({ ok: true, status: "unpriced" });
    const spent = aiLedger.spentThisMonth();
    if (spent >= config.monthlyCapUsd || spent + costUsd(price.price, usage) > config.monthlyCapUsd) return answer({ ok: true, status: "cap" });
    // No await between this check and the flag, so two presses make one call.
    if (pending || clock() - lastStarted < COOLDOWN_MS) return answer({ ok: true, status: "limited" });
    pending = true;
    lastStarted = clock();
    try {
      let reply;
      try {
        reply = await ai.complete("planning", { system, messages: [{ role: "user", content }], maxOutputTokens: usage.output });
      } catch (e) {
        if (e instanceof AiError && e.kind === "cap") return answer({ ok: true, status: "cap" });
        // The provider's own words may repeat what was sent: only the kind is logged.
        logger.warn(`The AI call for an automation draft failed (${e instanceof AiError ? e.kind : "error"})`);
        return answer({ ok: true, status: "unavailable", reason: "The AI service didn't answer. Try again later." });
      }
      if (reply.stop !== "end" || reply.toolCalls.length)
        return answer({ ok: true, status: "unavailable", reason: "The AI didn't finish its answer. Try a shorter request." });
      const read = readDraftAnswer(reply.text, sentIds);
      if (!read.ok) return answer({ ok: true, status: "refused", by: read.by, reason: read.reason });
      try {
        return answer(await judge(read.draft));
      } catch {
        logger.warn("Checking an automation draft against Home Assistant failed");
        return answer({ ok: true, status: "unavailable", reason: "Taxis couldn't read Home Assistant to check the draft, so it was dropped." });
      }
    } finally {
      pending = false;
    }
  });

  app.get("/automation-drafts", noStore, async (c) => {
    if (!ha || !rest || !target.ok) return c.json<InstalledDraftsResponse>({ ok: false, error: ctx.notConfigured }, 503);
    try {
      // The cached read unless asked: a draft applied a moment ago may not be in it.
      const fresh = c.req.query("refresh") === "1";
      const { read } = await reader.read(fresh);
      const h = read.live;
      const installed = Object.values(h.entities).filter((e) => e.domain === "automation" && isDraftId(e.automationId));
      const queued = waitingDrafts(changes.list());

      // Each on its own: one that can't be read never hides the others.
      const stored = new Map<string, { config: unknown }>();
      await mapLimit(installed, 6, async (e) => {
        try {
          const config = await rest.get("automation", e.automationId!);
          if (config !== null) stored.set(e.automationId!, { config });
        } catch (error) {
          logger.warn(`Reading the automation ${e.automationId} failed: ${ctx.errorText(error)}`);
        }
      });
      const parsed = installed.map((e) => {
        const found = stored.get(e.automationId!);
        return { e, found, is: found ? installedDraft(e.automationId!, found.config) : null };
      });

      let automations: AutomationLinks[] | null = null;
      if (installed.length || queued.length)
        try {
          automations = draftAutomations(await data(read, fresh));
        } catch (error) {
          logger.warn(`Reading the other automations failed: ${ctx.errorText(error)}`);
        }
      const starts = (id: string, draft: AutomationDraft) => automations && draftStarts({ id, draft, automations, members: membersOf(h) });

      const covers = await readCoverClasses(ha, [...parsed.flatMap((p) => (p.is?.kind === "untouched" ? [p.is.draft] : [])), ...queued.map((q) => q.draft)]);
      const drafts = parsed.map(({ e, found, is }): InstalledDraftItem => {
        const id = e.automationId!;
        const base = { id, entityId: e.entityId, name: e.name, state: stateOf(e.state) };
        if (!found || !is) return { ...base, kind: "unreadable" };
        if (is.kind !== "untouched") return { ...base, kind: "edited" };
        return {
          ...base,
          kind: "untouched",
          draft: is.draft,
          words: wordsOf(is.draft, h, covers),
          expected: draftHash(found.config),
          starts: starts(id, is.draft),
        };
      });
      const waiting = queued.map(({ changeId, id, draft }): PendingDraft => ({
        changeId,
        automationId: id,
        words: wordsOf(draft, h, covers),
        starts: starts(id, draft),
        alsoControlled: automations && alsoControlled(id, draft, automations, h),
      }));
      return c.json<InstalledDraftsResponse>({ ok: true, drafts, pending: waiting });
    } catch (e) {
      logger.error("Reading the automation drafts failed", ctx.errorText(e));
      return c.json<InstalledDraftsResponse>({ ok: false, error: ctx.errorText(e) }, 502);
    }
  });

  return app;
}
