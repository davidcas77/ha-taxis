import { describe, expect, it } from "vitest";
import { Hono } from "hono";

import { buildMockRegistry, handleMock, handleMockRest } from "../../scripts/mock-ha-core.ts";
import { DEFAULT_NAMING } from "../../shared/naming.ts";
import { EMPTY_INVENTORY } from "../../shared/inventory.ts";
import { EMPTY_PARAMETERS } from "../../shared/parameters.ts";
import type { AppContext } from "../context.ts";
import { CACHE_MS, HaReader } from "../ha/reader.ts";
import { buildHierarchy, type RawRegistry } from "../model/hierarchy.ts";
import { hierarchyRoutes } from "./hierarchy.ts";

// The demo house, with what was asked for each stored config.
function setup() {
  const home = buildMockRegistry();
  const asked: string[] = [];
  const rest = {
    get: async (kind: string, id: string) => {
      asked.push(`${kind}/${id}`);
      return handleMockRest(home, "GET", `/api/config/${kind}/config/${id}`, undefined).body ?? null;
    },
  };
  const raw = home as unknown as RawRegistry;
  const ctx = {
    reader: { read: async () => ({ read: { raw, live: buildHierarchy(raw, "now") } }), configs: { view: () => rest } },
    settings: { naming: () => DEFAULT_NAMING, inventory: () => EMPTY_INVENTORY, parameters: () => EMPTY_PARAMETERS },
    ha: {
      command: async (type: string, payload: Record<string, unknown> = {}) => {
        const reply = handleMock(home, type, payload) as { result?: unknown };
        return reply.result;
      },
    },
    rest,
    clock: () => 0,
    logger: { warn: () => {}, error: () => {} },
    errorText: (e: unknown) => String(e),
  } as unknown as AppContext;
  const app = new Hono().route("/api", hierarchyRoutes(ctx));
  const state = async (query = "") => (await app.request(`/api/recipes/state${query}`)).json();
  return { asked, state };
}

describe("GET /api/recipes/state", () => {
  it("reads no config of the user's own for the Recipes page", async () => {
    const t = setup();
    const answer = await t.state();
    expect(answer).toMatchObject({ ok: true });
    expect(answer).not.toHaveProperty("controls");
    expect(t.asked).toEqual([]);
  });

  it("says what each automation controls when the panel asks", async () => {
    const t = setup();
    const answer = await t.state("?controls=1");
    expect(Object.keys(answer.controls).length).toBeGreaterThan(0);
    expect(t.asked).toContain("automation/1700000000001");
    // What starts each of them, beside the unchanged map of what it controls.
    expect(Object.keys(answer.starts).sort()).toEqual(Object.keys(answer.controls).sort());
    expect(Object.values(answer.starts).flat().length).toBeGreaterThan(0);
  });
});

describe("GET /api/recipes/state?read=", () => {
  // The real reader over the demo house, with a clock the test moves and a count of registry reads.
  function withReader() {
    const home = buildMockRegistry();
    let now = Date.parse("2027-01-01T00:00:00Z");
    let reads = 0;
    const ha = {
      command: async <T>(type: string, payload: Record<string, unknown> = {}) => {
        if (type === "config/area_registry/list") reads += 1;
        return (handleMock(home, type, payload) as { result?: unknown }).result as T;
      },
    };
    const rest = { get: async () => null };
    const logger = { info: () => {}, warn: () => {}, error: () => {} };
    const reader = new HaReader({ ha, rest, notConfigured: "", clock: () => now, logger } as unknown as ConstructorParameters<typeof HaReader>[0]);
    const ctx = { reader, ha, rest, logger, settings: { naming: () => DEFAULT_NAMING }, errorText: String } as unknown as AppContext;
    const app = new Hono().route("/api", hierarchyRoutes(ctx));
    const fetchedAt = async (query: string) => (await (await app.request(`/api/recipes/state${query}`)).json()).fetchedAt as string;
    const first = async () => {
      const at = (await reader.read(false)).read.live.fetchedAt;
      now += CACHE_MS + 1;
      return at;
    };
    return { reader, fetchedAt, first, reads: () => reads };
  }

  it("answers from the read the page shows, even past the cache time", async () => {
    const t = withReader();
    const at = await t.first();
    expect(await t.fetchedAt(`?read=${encodeURIComponent(at)}`)).toBe(at);
    expect(t.reads()).toBe(1);
  });

  it("reads again when the named read is not the one held", async () => {
    const t = withReader();
    const at = await t.first();
    expect(await t.fetchedAt("?read=2000-01-01T00%3A00%3A00.000Z")).not.toBe(at);
    expect(t.reads()).toBe(2);
  });

  it("reads again on refresh=1", async () => {
    const t = withReader();
    const at = await t.first();
    expect(await t.fetchedAt(`?refresh=1&read=${encodeURIComponent(at)}`)).not.toBe(at);
    expect(t.reads()).toBe(2);
  });

  it("never serves a read from before invalidate()", async () => {
    const t = withReader();
    const at = await t.first();
    t.reader.invalidate();
    expect(await t.fetchedAt(`?read=${encodeURIComponent(at)}`)).not.toBe(at);
    expect(t.reads()).toBe(2);
  });
});
