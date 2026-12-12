import { runHealth, type HealthOptions } from "../../shared/health.ts";
import { publicChange } from "../changes/store.ts";
import type { AppContext } from "../context.ts";
import type { Read } from "../ha/reader.ts";
import type { Snapshot } from "../references/snapshot.ts";
import { healthSnapshot } from "./assemble.ts";

type ReadReportContext = Pick<AppContext, "clock"> & {
  reader: Pick<AppContext["reader"], "read" | "references" | "blueprints">;
  settings: Pick<AppContext["settings"], "inventory" | "naming" | "parameters">;
  changes: Pick<AppContext["changes"], "list">;
};

export async function readHealthReport(ctx: ReadReportContext, refresh: boolean, options: Partial<HealthOptions>, scope: "full" | "reporting" = "full") {
  const { reader } = ctx;
  const { read, cached } = await reader.read(refresh);
  const references = scope === "full" ? await reader.references(read, refresh) : { items: [], notes: [] };
  const blueprints = scope === "full" ? await reader.blueprints(read, refresh) : null;
  const report = reportFromRead(ctx, read, options, scope, references, blueprints);
  return { report, h: read.live, read, cached: cached && !refresh };
}

export function reportFromRead(
  ctx: Omit<ReadReportContext, "reader">,
  read: Read,
  options: Partial<HealthOptions>,
  scope: "full" | "reporting",
  references: Pick<Snapshot, "items" | "notes"> = { items: [], notes: [] },
  blueprints: Record<string, number | null> | null = null,
) {
  const { settings, changes } = ctx;
  return runHealth(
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
}
