import { Hono } from "hono";

import type { AutomationConfiguration } from "../../shared/automation-explanation.ts";
import { automationJobs } from "../../shared/handover.ts";
import { areaThermostats, canonicalLightGroups, type RecipesResponse } from "../../shared/recipes.ts";
import type { HierarchyResponse } from "../../shared/types.ts";
import { readBlueprintInventory } from "../blueprints.ts";
import { previewHierarchy } from "../changes/preview.ts";
import { readInstalled } from "../changes/recipes.ts";
import { summarizeAutomationConfig } from "../ha/automation-trace.ts";
import type { AppContext } from "../context.ts";
import { healthSnapshot } from "../health/assemble.ts";
import { snapshot } from "../references/snapshot.ts";

// Read-only views of Home Assistant: the hierarchy (with the change list laid
// over it), the blueprint inventory, and what the recipes installed.
export function hierarchyRoutes(ctx: AppContext): Hono {
  const { reader, changes, settings, logger, ha, rest } = ctx;
  const app = new Hono();

  app.get("/hierarchy", async (c) => {
    const refresh = c.req.query("refresh") === "1";
    try {
      // Refresh is the explicit "read it again" of the main page, so it is also
      // when a snapshot is kept.
      const { read, cached } = await reader.read(refresh, { snapshot: refresh });
      const pending = changes.list();
      const hierarchy = previewHierarchy(read, pending);
      return c.json<HierarchyResponse>({ ok: true, hierarchy, cached });
    } catch (e) {
      const message = ctx.errorText(e);
      logger.error("Reading Home Assistant failed", message);
      return c.json<HierarchyResponse>({ ok: false, error: message }, 502);
    }
  });

  app.get("/blueprints", async (c) => {
    if (!ha) return c.json({ ok: false, error: "Home Assistant is not configured." }, 503);
    return c.json(await readBlueprintInventory(ha, ctx.redact));
  });

  // What recipes need to know that the registries don't say: which Taxis
  // blueprints Home Assistant has, the recipes' automations and timers it holds,
  // and what else controls each area's light group. Read-only.
  app.get("/recipes/state", async (c) => {
    if (!ha || !rest) return c.json<RecipesResponse>({ ok: false, error: ctx.notConfigured }, 503);
    try {
      const refresh = c.req.query("refresh") === "1";
      // The page names the read it shows, so that the answer is about the same one.
      const shown = c.req.query("read");
      const read = !refresh && shown ? await reader.readFor(shown) : (await reader.read(refresh)).read;
      const installed = await readInstalled(
        { ha, rest: reader.configs.view(refresh) },
        read.raw,
        canonicalLightGroups(read.live, settings.naming()),
        areaThermostats(read.live),
      );
      // Only when asked: every config takes a while to read.
      // Failing here leaves the recipes' answer as it is.
      let controls: Record<string, string[]> | undefined;
      let starts: Record<string, string[]> | undefined;
      let pressed: Record<string, string[]> | undefined;
      let unread: string[] | undefined;
      // What each automation does, from the same configs.
      let summaries: Record<string, AutomationConfiguration | null> | undefined;
      if (c.req.query("controls") === "1")
        try {
          // Configs only: no dashboard is asked for. What other pages read is reused.
          const snap = await snapshot({ ha: { command: async <T>() => null as T }, rest: reader.configs.view(refresh) }, read.raw.states, read.raw.entities);
          try {
            const projection = { h: read.live, redact: ctx.redact };
            summaries = Object.fromEntries(
              snap.items.flatMap((item) =>
                item.kind === "automation" && item.entityId ? [[item.entityId, summarizeAutomationConfig(item.config, projection)] as const] : [],
              ),
            );
          } catch (e) {
            logger.warn(`Working out what the automations do failed: ${ctx.errorText(e)}`);
          }
          // What starts each of them too: the same lights are not yet the same job.
          ({ controls, starts, pressed, unread } = automationJobs({
            snapshot: healthSnapshot(read.raw, read.live, snap, null),
            inventory: settings.inventory(),
            naming: settings.naming(),
            parameters: settings.parameters(),
            changes: [],
            now: ctx.clock(),
          }));
        } catch (e) {
          logger.warn(`Working out what the automations control failed: ${ctx.errorText(e)}`);
        }
      return c.json<RecipesResponse>({ ok: true, installed, controls, starts, pressed, unread, summaries, fetchedAt: read.live.fetchedAt });
    } catch (e) {
      const message = ctx.errorText(e);
      logger.error("Reading what the recipes installed failed", message);
      return c.json<RecipesResponse>({ ok: false, error: message }, 502);
    }
  });

  return app;
}
