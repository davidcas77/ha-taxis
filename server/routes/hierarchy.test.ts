import { describe, expect, it } from "vitest";
import { Hono } from "hono";

import { buildMockRegistry, handleMock, handleMockRest } from "../../scripts/mock-ha-core.ts";
import { DEFAULT_NAMING } from "../../shared/naming.ts";
import { EMPTY_INVENTORY } from "../../shared/inventory.ts";
import { EMPTY_PARAMETERS } from "../../shared/parameters.ts";
import type { AppContext } from "../context.ts";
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
