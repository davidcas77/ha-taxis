import { runHealth, type HealthOptions } from "../../shared/health.ts";
import { publicChange } from "../changes/store.ts";
import type { AppContext } from "../context.ts";
import { healthSnapshot } from "./assemble.ts";

type ReadReportContext = Pick<AppContext, "clock"> & {
  reader: Pick<AppContext["reader"], "read" | "references" | "blueprints">;
  settings: Pick<AppContext["settings"], "inventory" | "naming" | "parameters">;
  changes: Pick<AppContext["changes"], "list">;
};

export async function readHealthReport(ctx: ReadReportContext, refresh: boolean, options: Partial<HealthOptions>, scope: "full" | "reporting" = "full") {
  const { reader, settings, changes } = ctx;
  const { read, cached } = await reader.read(refresh);
  const references = scope === "full" ? await reader.references(read, refresh) : { items: [], notes: [] };
  const blueprints = scope === "full" ? await reader.blueprints(read, refresh) : null;
  const report = runHealth(
    {
      snapshot: healthSnapshot(read.raw, read.live, references, blueprints),
      inventory: settings.inventory(),
      naming: settings.naming(),
      parameters: settings.parameters(),
      changes: scope === "full" ? changes.list().map(publicChange) : [],
      now: ctx.clock(),
      options,
    },
    scope,
  );
  return { report, h: read.live, cached: cached && !refresh };
}
