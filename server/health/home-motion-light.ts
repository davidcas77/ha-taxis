import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { HOME_OBSERVER_INTERVAL_MS } from "../../shared/home-observer.ts";
import { roomMotionLightSignal, type HomeMotionLightResponse, type HomeMotionLightSample } from "../../shared/room-motion-light.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import type { RestClient } from "../context.ts";
import { CACHE_MS } from "../ha/reader.ts";
import { validRoomMotionLightId } from "../ha/room-motion-light-history.ts";
import { binaryHistoryState } from "./room-motion-light.ts";
import { readRoomMotionLight, roomMotionLightPair } from "./read-room-motion-light.ts";

const KEY = "home-motion-light";
const SAMPLE_MAX_AGE_MS = HOME_OBSERVER_INTERVAL_MS * 2;
const FINDING_MAX_AGE_MS = HOME_OBSERVER_INTERVAL_MS * 24;
type PairIds = { motion: string; light: string };
type Held = { value: HomeMotionLightSample; valid: () => boolean; identity: string };
type Dependencies = {
  db: DatabaseSync;
  available: boolean;
  rest: Pick<RestClient, "request"> | null;
  clock: () => number;
  currentHierarchy: () => Hierarchy | null;
  redact: (text: string) => string;
};

function rotatingPairs(h: Hierarchy, redact: Dependencies["redact"]) {
  const rooms = new Map<string, { motion: string[]; light: string[] }>();
  for (const entity of Object.values(h.entities)) {
    const { entityId, areaId, state } = entity;
    if (!areaId || areaId.length > 255 || redact(areaId) !== areaId || redact(entityId) !== entityId || binaryHistoryState(state) === null) continue;
    const key = entity.domain === "light" ? "light" : "motion";
    if (!validRoomMotionLightId(entityId, key) || !roomMotionLightSignal(h, areaId, entity, key)) continue;
    const pairs = rooms.get(areaId) ?? { motion: [], light: [] };
    pairs[key].push(entityId);
    rooms.set(areaId, pairs);
  }
  return [...rooms.keys()].sort().flatMap((areaId) => {
    const { motion, light } = rooms.get(areaId)!;
    return motion.length && light.length ? [{ areaId, motion: motion.sort(), light: light.sort(), count: motion.length * light.length }] : [];
  });
}

function pairIdentity(pair: { motion: EntityItem; light: EntityItem }) {
  return JSON.stringify([pair.motion, pair.light].map(({ deviceId, platform, configEntryId }) => [deviceId, platform, configEntryId]));
}

export function homeMotionLight(deps: Dependencies) {
  const available = deps.available && deps.rest !== null;
  const get = deps.db.prepare("SELECT value FROM settings WHERE key = ?");
  const put = deps.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  let enabled = false;
  try {
    const row = get.get(KEY) as { value: string } | undefined;
    enabled = row?.value === "true";
  } catch {
    // Invalid settings leave the local check disabled.
  }
  let version = 0;
  let running = false;
  let lastRead: number | null = null;
  let attempt: number | null = null;
  let latest: Held | null = null;
  let finding: Held | null = null;
  let lastArea = "";
  const cursors = new Map<string, PairIds>();
  const forget = () => {
    latest = null;
    finding = null;
  };
  const pause = () => {
    version++;
    attempt = null;
    forget();
    lastArea = "";
    cursors.clear();
  };
  const currentPair = (areaId: string, ids: PairIds, identity: string) => {
    const h = deps.currentHierarchy();
    const pair = h && roomMotionLightPair(h, areaId, ids.motion, ids.light);
    return pair && pairIdentity(pair) === identity;
  };
  const discardStale = () => {
    const stale = (held: Held, maxAge: number) => {
      const age = deps.clock() - Date.parse(held.value.checkedAt);
      return age < 0 || age > maxAge || !held.valid() || !currentPair(held.value.areaId, held.value, held.identity);
    };
    if (latest && stale(latest, SAMPLE_MAX_AGE_MS)) latest = null;
    if (finding && stale(finding, FINDING_MAX_AGE_MS)) finding = null;
  };
  const check = async (h: Hierarchy, stillCurrent: () => boolean) => {
    const { rest, clock, redact } = deps;
    if (!available || !enabled || !rest || running || !stillCurrent()) return;
    discardStale();
    const now = clock();
    const inventoryAge = now - Date.parse(h.fetchedAt);
    if (!Number.isFinite(inventoryAge) || inventoryAge < 0 || inventoryAge > CACHE_MS) {
      forget();
      return;
    }
    const rooms = rotatingPairs(h, redact);
    if (!rooms.length) {
      forget();
      lastArea = "";
      cursors.clear();
      return;
    }
    if (lastRead !== null && now - lastRead < HOME_OBSERVER_INTERVAL_MS) return;
    const liveRooms = new Set(rooms.map(({ areaId }) => areaId));
    for (const id of cursors.keys()) if (!liveRooms.has(id)) cursors.delete(id);
    const next = rooms.findIndex(({ areaId }) => areaId > lastArea);
    const index = next === -1 ? 0 : next;
    const { areaId, motion, light, count } = rooms[index];
    const previous = cursors.get(areaId);
    const motionIndex = previous ? motion.indexOf(previous.motion) : -1;
    const lightIndex = previous ? light.indexOf(previous.light) : -1;
    const position = motionIndex < 0 || lightIndex < 0 ? 0 : (motionIndex * light.length + lightIndex + 1) % count;
    const ids = { motion: motion[Math.floor(position / light.length)], light: light[position % light.length] };
    const pair = roomMotionLightPair(h, areaId, ids.motion, ids.light);
    if (!pair) return;
    const identity = pairIdentity(pair);
    if (!currentPair(areaId, ids, identity)) return;

    const started = version;
    const valid = () => enabled && version === started && stillCurrent();
    running = true;
    lastRead = now;
    attempt = now;
    lastArea = areaId;
    cursors.set(areaId, ids);
    try {
      const { from, until, observation } = await readRoomMotionLight(rest, pair, 24, now);
      if (!valid() || !currentPair(areaId, ids, identity)) return;
      const rotation = {
        eligibleRooms: rooms.length,
        eligiblePairs: rooms.reduce((sum, item) => sum + item.count, 0),
        roomPosition: index + 1,
        pairPosition: position + 1,
        pairsInRoom: count,
      };
      latest = { valid, identity, value: { checkedAt: new Date(clock()).toISOString(), areaId, ...ids, from, until, rotation, observation } };
      if (observation.kind === "observed" && (observation.motionCadence || observation.cadence || observation.duration)) finding = latest;
    } catch {
      if (valid()) latest = null;
    } finally {
      running = false;
    }
  };

  function routes(parentEnabled: () => boolean) {
    const app = new Hono();
    const status = (): HomeMotionLightResponse => {
      discardStale();
      const monitorEnabled = parentEnabled();
      const active = available && enabled && monitorEnabled;
      return {
        ok: true,
        available,
        monitorEnabled,
        enabled: available && enabled,
        running: active && running,
        lastAttemptAt: active && attempt !== null ? new Date(attempt).toISOString() : null,
        snapshot: active ? (latest?.value ?? null) : null,
        finding: active ? (finding?.value ?? null) : null,
      };
    };
    app.get("/health/home-motion-light", (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(status());
    });
    app.put("/settings/home-motion-light", async (c) => {
      c.header("Cache-Control", "no-store");
      const body: unknown = await c.req.json().catch(() => null);
      if (!body || typeof body !== "object" || Object.keys(body).length !== 1 || !("enabled" in body) || typeof body.enabled !== "boolean")
        return c.json<HomeMotionLightResponse>({ ok: false, error: "Choose whether to check motion and light patterns locally." }, 400);
      if (!available) return c.json<HomeMotionLightResponse>({ ok: false, error: "Background checks require the supervised Taxis app." }, 409);
      if (enabled !== body.enabled) {
        put.run(KEY, JSON.stringify(body.enabled));
        enabled = body.enabled;
        pause();
      }
      return c.json(status());
    });
    return app;
  }

  return { check, pause, readFailed: forget, routes };
}
