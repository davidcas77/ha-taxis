import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  floorPlanHistoryChannel,
  MAX_FLOOR_PLAN_LINK_HISTORY_CHANNELS,
  validFloorPlanHistoryId,
  type FloorPlanHistoryKind,
  type FloorPlanLinkHistoryChannel,
  type FloorPlanLinkHistoryResponse,
} from "../../shared/floor-plan-link-history.ts";
import { isObj } from "../../shared/health/automation-scan.ts";
import type { EntityItem } from "../../shared/types.ts";
import type { AppContext } from "../context.ts";
import { floorPlanLinkHistoryPath, FLOOR_PLAN_LINK_HISTORY_WINDOW_MS, MAX_FLOOR_PLAN_LINK_HISTORY_CHUNK } from "../ha/floor-plan-link-history.ts";
import { ROOM_OCCUPANCY_RECORDER_SETTLE_MS } from "../ha/room-occupancy-history.ts";
import { summarizeFloorPlanInterruptions, type FloorPlanUnavailability } from "../health/floor-plan-interruptions.ts";
import { observeRoomWalkthrough } from "../health/room-walkthrough.ts";

type Context = Pick<AppContext, "ha" | "rest" | "clock" | "redact"> & { reader: Pick<AppContext["reader"], "read" | "backgroundReadGuard"> };
type Selected = { entity: EntityItem; kind: FloorPlanHistoryKind };
const PATH = "/floor-plan/link-history";
const MAX_BODY_BYTES = 18 * 1024;
const DEADLINE_MS = 30_000;
const MAX_RECORDER_READS = 8;
const duringApply = { ok: false, error: "Home Assistant settings may be changing. Try again after Apply finishes." } as const;

export function floorPlanLinkHistoryRoutes({ ha, rest, clock, reader, redact }: Context) {
  const app = new Hono();
  let checking = false;

  app.post(
    PATH,
    async (c, next) => {
      c.header("Cache-Control", "no-store");
      if (
        c.req.header("x-taxis-request") !== "1" ||
        c.req.method !== "POST" ||
        c.req.url.includes("?") ||
        !/^application\/json(?:\s*;|$)/i.test(c.req.header("content-type") ?? "")
      )
        return c.json<FloorPlanLinkHistoryResponse>({ ok: false, error: "Use a Taxis JSON request with no query parameters." }, 400);
      await next();
    },
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json<FloorPlanLinkHistoryResponse>({ ok: false, error: "The channel list is too large." }, 413) }),
    async (c) => {
      const body: unknown = await c.req.json().catch(() => null);
      const ids: unknown = isObj(body) && Object.keys(body).length === 1 && Object.hasOwn(body, "entities") ? body.entities : null;
      if (
        !Array.isArray(ids) ||
        ids.length === 0 ||
        ids.length > MAX_FLOOR_PLAN_LINK_HISTORY_CHANNELS ||
        new Set(ids).size !== ids.length ||
        !ids.every((id): id is string => validFloorPlanHistoryId(id) && redact(id) === id)
      )
        return c.json<FloorPlanLinkHistoryResponse>({ ok: false, error: "Choose up to 64 distinct linked channels." }, 400);
      if (!ha || !rest) return c.json<FloorPlanLinkHistoryResponse>({ ok: false, error: "Home Assistant history is unavailable." }, 503);
      if (checking) return c.json<FloorPlanLinkHistoryResponse>({ ok: false, error: "Another drawing history check is running. Try again shortly." }, 429);
      const stillCurrent = reader.backgroundReadGuard();
      if (!stillCurrent) return c.json<FloorPlanLinkHistoryResponse>(duringApply, 409);

      checking = true;
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), DEADLINE_MS);
      const signal = AbortSignal.any([deadline.signal, c.req.raw.signal]);
      const inventory = Promise.resolve().then(() => reader.read(true));
      try {
        const current = await unlessAborted(inventory, signal);
        if (!stillCurrent()) return c.json<FloorPlanLinkHistoryResponse>(duringApply, 409);
        if (!current || current.cached)
          return c.json<FloorPlanLinkHistoryResponse>({ ok: false, error: "Taxis needs current Home Assistant channel assignments for this check." }, 502);
        const live = current.read.live;
        const eligible: Selected[] = [];
        const channels = new Map<string, FloorPlanLinkHistoryChannel>();
        for (const id of ids) {
          const entity = Object.hasOwn(live.entities, id) ? live.entities[id] : undefined;
          const kind = floorPlanHistoryChannel(live, entity);
          const safeArea = entity?.areaId == null || redact(entity.areaId) === entity.areaId;
          if (!entity || !kind || !safeArea) {
            channels.set(id, {
              entityId: id,
              kind: null,
              areaId: null,
              status: "ineligible",
              changeCount: 0,
              knownMs: 0,
              hasGaps: false,
              currentUnavailable: false,
            });
            continue;
          }
          eligible.push({ entity, kind });
          channels.set(id, {
            entityId: id,
            kind,
            areaId: entity.areaId,
            status: "unreadable",
            changeCount: 0,
            knownMs: 0,
            hasGaps: false,
            currentUnavailable: entity.state !== "off" && entity.state !== "on",
          });
        }

        const end = clock() - ROOM_OCCUPANCY_RECORDER_SETTLE_MS;
        const start = end - FLOOR_PLAN_LINK_HISTORY_WINDOW_MS;
        const from = new Date(start).toISOString();
        const until = new Date(end).toISOString();
        const pending = historyBatches(eligible);
        const unavailability: FloorPlanUnavailability[] = [];
        for (let count = 1; pending.length && count <= MAX_RECORDER_READS && !signal.aborted; count++) {
          if (!stillCurrent()) return c.json<FloorPlanLinkHistoryResponse>(duringApply, 409);
          const batch = pending.shift()!;
          const path = floorPlanLinkHistoryPath(
            batch.map(({ entity }) => entity.entityId),
            from,
            until,
          );
          const response = await unlessAborted(
            rest.request("GET", path, undefined, signal).catch(() => null),
            signal,
          );
          if (!stillCurrent()) return c.json<FloorPlanLinkHistoryResponse>(duringApply, 409);
          // These channels use the same validated on/off Recorder model as the walkthrough.
          const evidence =
            response?.status === 200
              ? observeRoomWalkthrough(
                  response.body,
                  batch.map(({ entity }) => ({ entity, kind: "light" })),
                  start,
                  end,
                  (entityId, at) => {
                    const areaId = channels.get(entityId)?.areaId;
                    if (areaId != null) unavailability.push({ entityId, areaId, at });
                  },
                )
              : null;
          const capped = response?.status === 206 || response?.status === 413 || evidence?.kind === "history-limited";
          // Do not defer anyone's first read to pursue a capped chunk.
          if (capped && batch.length > 1 && count + pending.length + 2 <= MAX_RECORDER_READS) {
            const middle = Math.ceil(batch.length / 2);
            pending.push(batch.slice(0, middle), batch.slice(middle));
          }
          if (evidence?.kind !== "observed") continue;
          for (const item of evidence.channels) {
            const summary = channels.get(item.entityId)!;
            summary.status = item.status === "no-reliable-history" ? "no-data" : item.status === "no-change" ? "steady" : "changed";
            summary.changeCount = item.totalChanges;
            summary.knownMs = item.knownMs;
            summary.hasGaps = item.hasGaps;
          }
        }
        if (!stillCurrent()) return c.json<FloorPlanLinkHistoryResponse>(duringApply, 409);
        return c.json<FloorPlanLinkHistoryResponse>({
          ok: true,
          from,
          until,
          channels: [...channels.values()],
          interruptions: summarizeFloorPlanInterruptions(unavailability),
        });
      } catch {
        if (!stillCurrent()) return c.json<FloorPlanLinkHistoryResponse>(duringApply, 409);
        return c.json<FloorPlanLinkHistoryResponse>({ ok: false, error: "Taxis could not verify the linked Home Assistant channels." }, 502);
      } finally {
        clearTimeout(timer);
        // Keep one fresh inventory read in flight even if the caller times out first.
        void inventory.then(
          () => {
            checking = false;
          },
          () => {
            checking = false;
          },
        );
      }
    },
  );

  return app;
}

function historyBatches(eligible: readonly Selected[]): Selected[][] {
  if (!eligible.length) return [];
  if (eligible.length <= MAX_FLOOR_PLAN_LINK_HISTORY_CHUNK) return [[...eligible]];
  // Put likely high-traffic sensors in separate reads when possible.
  const isActivity = ({ kind }: Selected) => kind === "motion" || kind === "presence";
  const activity = eligible.filter(isActivity);
  const remaining = eligible.filter((item) => !isActivity(item));
  const size = Math.ceil(eligible.length / MAX_FLOOR_PLAN_LINK_HISTORY_CHUNK);
  let offset = 0;
  return Array.from({ length: size }, (_, index) => {
    const group = activity.filter((_, position) => position % size === index);
    const capacity = MAX_FLOOR_PLAN_LINK_HISTORY_CHUNK - group.length;
    group.push(...remaining.slice(offset, offset + capacity));
    offset += capacity;
    return group;
  });
}

async function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | null> {
  let onAbort!: () => void;
  const aborted = new Promise<null>((resolve) => {
    onAbort = () => resolve(null);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
