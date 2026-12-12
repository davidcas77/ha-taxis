import { Hono } from "hono";
import type { HelperConsumersResponse, HelperRuleReference, HelperRuleStatus } from "../../shared/helper-consumers.ts";
import { organizeEntityType } from "../../shared/organize.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import type { AppContext } from "../context.ts";
import { countId } from "../references/rewrite.ts";
import type { Snapshot } from "../references/snapshot.ts";

const OUTPUT_LIMIT = 30;
const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;

function statusOf(entity: EntityItem): HelperRuleStatus {
  if (entity.disabled) return "disabled";
  if (entity.restored) return "unknown";
  switch (entity.state) {
    case "on":
      return entity.domain === "automation" ? "enabled" : "running";
    case "off":
      return entity.domain === "automation" ? "off" : "idle";
    case "unavailable":
      return "unavailable";
    default:
      return "unknown";
  }
}

function inspect(h: Hierarchy, snapshot: Snapshot, helperId: string, redact: (text: string) => string): HelperConsumersResponse {
  const readable = new Map(
    snapshot.items.flatMap((item) =>
      (item.kind === "automation" || item.kind === "script") && item.entityId && item.config !== null ? [[item.entityId, item.config] as const] : [],
    ),
  );
  let scanned = 0;
  let unreadable = 0;
  const matches: HelperRuleReference[] = [];
  for (const entity of Object.values(h.entities)) {
    if (entity.domain !== "automation" && entity.domain !== "script") continue;
    if (!readable.has(entity.entityId)) {
      unreadable += 1;
      continue;
    }
    scanned += 1;
    if (
      !countId(readable.get(entity.entityId), helperId) ||
      entity.entityId.length > 255 ||
      !ENTITY_ID.test(entity.entityId) ||
      redact(entity.entityId) !== entity.entityId
    )
      continue;
    matches.push({ entityId: entity.entityId, kind: entity.domain, name: redact(entity.name).slice(0, 120), status: statusOf(entity) });
  }
  matches.sort(
    (a, b) =>
      Number(b.status === "enabled") - Number(a.status === "enabled") ||
      a.kind.localeCompare(b.kind) ||
      a.name.localeCompare(b.name) ||
      a.entityId.localeCompare(b.entityId),
  );
  return { ok: true, checkedAt: new Date(snapshot.takenAt).toISOString(), scanned, unreadable, matched: matches.length, rules: matches.slice(0, OUTPUT_LIMIT) };
}

export function helperConsumersRoutes(ctx: Pick<AppContext, "ha" | "rest" | "redact"> & { reader: Pick<AppContext["reader"], "read" | "references"> }) {
  const app = new Hono();
  app.get("/health/helper-consumers/:entityId", async (c) => {
    c.header("Cache-Control", "no-store");
    const id = c.req.param("entityId");
    if (id.length > 255 || !ENTITY_ID.test(id) || ctx.redact(id) !== id) {
      return c.json<HelperConsumersResponse>({ ok: false, error: "Choose an existing helper." }, 400);
    }
    if (!ctx.ha || !ctx.rest) return c.json<HelperConsumersResponse>({ ok: false, error: "Home Assistant is unavailable." }, 503);
    const refresh = c.req.query("refresh") === "1";
    try {
      const { read } = await ctx.reader.read(refresh);
      if (!Object.hasOwn(read.live.entities, id) || organizeEntityType(read.live.entities[id]) !== "helpers") {
        return c.json<HelperConsumersResponse>({ ok: false, error: "This helper could not be found in Home Assistant." }, 404);
      }
      const snapshot = await ctx.reader.references(read, refresh);
      return c.json<HelperConsumersResponse>(inspect(read.live, snapshot, id, ctx.redact));
    } catch {
      return c.json<HelperConsumersResponse>({ ok: false, error: "Could not check automation and script references." }, 502);
    }
  });
  return app;
}
