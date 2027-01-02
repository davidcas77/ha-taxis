import { describe, expect, it, vi } from "vitest";

import { buildMockRegistry, withButtonDemo, withHealthDemo, withRecipeDemo, withSmartDemo } from "../../scripts/mock-ha-core.ts";
import { fakeHa } from "../references/fake-ha.ts";
import { CACHE_MS, HaReader } from "./reader.ts";

// Automation configs for display come over the WebSocket, without a REST request each.

const PLAIN = "1700000000001";
const BLUEPRINT = "taxis_occupancy_living";
const OTHER_ID = "demo_door_sensor_single";

async function setup() {
  const t = fakeHa(withButtonDemo(withSmartDemo(withHealthDemo(withRecipeDemo(buildMockRegistry())))));
  let now = 1_000_000;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const reader = new HaReader({ ha: t.ha, rest: t.api, notConfigured: "no", clock: () => now, logger });
  const { read } = await reader.read(false);
  return {
    t,
    reader,
    read,
    advance: () => (now += CACHE_MS + 1),
    get: (id: string, fresh = false) => reader.configs.get("automation", id, fresh),
    restOf: (id: string) => t.rest.filter((c) => c.path.endsWith(`/automation/config/${id}`)).length,
    wsReads: () => t.ws.filter((c) => c.type === "automation/config").length,
  };
}

describe("automation configs without a REST request each", () => {
  it("answers a plain automation over the WebSocket", async () => {
    const s = await setup();
    expect(await s.get(PLAIN)).toEqual(s.t.home.automations[PLAIN]);
    expect(s.wsReads()).toBe(1);
    expect(s.t.rest).toHaveLength(0);
  });

  it("reads a blueprint automation over REST, once, until its expanded config changes", async () => {
    const s = await setup();
    const stored = s.t.home.automations[BLUEPRINT];
    expect((await s.get(BLUEPRINT))?.use_blueprint).toEqual(stored.use_blueprint);
    expect(s.restOf(BLUEPRINT)).toBe(1);

    s.advance();
    expect(await s.get(BLUEPRINT)).toEqual(stored);
    expect(s.restOf(BLUEPRINT)).toBe(1);
    expect(s.wsReads()).toBe(2);

    stored.alias = "Renamed";
    s.advance();
    expect((await s.get(BLUEPRINT))?.alias).toBe("Renamed");
    expect(s.restOf(BLUEPRINT)).toBe(2);
  });

  it("shares one read of which automations come from a blueprint", async () => {
    const s = await setup();
    await Promise.all([s.get(PLAIN), s.get(BLUEPRINT), s.get(OTHER_ID)]);
    expect(s.t.ws.filter((c) => c.type === "blueprint/list")).toHaveLength(1);
  });

  it("still finds no config for a YAML automation", async () => {
    const s = await setup();
    expect(await s.get("hall_night")).toBeNull();
    s.advance();
    expect(await s.get("hall_night")).toBeNull();
    // Null is never remembered.
    expect(s.restOf("hall_night")).toBe(2);
  });

  it("asks REST for an id of another form", async () => {
    const s = await setup();
    expect(await s.get(OTHER_ID)).toEqual(s.t.home.automations[OTHER_ID]);
    expect(s.restOf(OTHER_ID)).toBe(1);
  });

  it("asks REST when two entities share an id or none has it", async () => {
    const s = await setup();
    s.read.raw.states.push({ entity_id: "automation.copy", state: "on", attributes: { id: PLAIN } });
    await s.get(PLAIN);
    expect(s.restOf(PLAIN)).toBe(1);
    expect(await s.get("1799999999999")).toBeNull();
    expect(s.restOf("1799999999999")).toBe(1);
    expect(s.wsReads()).toBe(0);
  });

  it.each(["automation/config", "blueprint/list", "search/related"])("answers as REST does when %s is refused", async (type) => {
    const s = await setup();
    s.t.failRead.add(type);
    expect(await s.get(PLAIN)).toEqual(s.t.home.automations[PLAIN]);
    expect(await s.get(BLUEPRINT)).toEqual(s.t.home.automations[BLUEPRINT]);
    expect(s.restOf(PLAIN)).toBe(1);
    expect(s.restOf(BLUEPRINT)).toBe(1);
  });

  it("uses REST only for a fresh read", async () => {
    const s = await setup();
    await s.get(PLAIN, true);
    await s.get(BLUEPRINT, true);
    await s.reader.references(s.read, true);
    expect(s.t.ws.filter((c) => c.type === "automation/config" || c.type === "blueprint/list")).toHaveLength(0);
    expect(s.restOf(PLAIN)).toBe(2);
  });

  it("does not remember an answer that was under way when Apply dropped the caches", async () => {
    const s = await setup();
    s.t.after = ({ rest }) => {
      if (rest) s.reader.invalidate();
    };
    await s.get(BLUEPRINT);
    s.t.after = null;
    await s.get(BLUEPRINT);
    expect(s.restOf(BLUEPRINT)).toBe(2);
    await s.get(BLUEPRINT, false);
    s.advance();
    await s.get(BLUEPRINT);
    expect(s.restOf(BLUEPRINT)).toBe(2);
  });

  it("holds a plain answer until Apply drops the caches", async () => {
    const s = await setup();
    const before = structuredClone(s.t.home.automations[PLAIN]);
    expect(await s.get(PLAIN)).toEqual(before);
    s.t.home.automations[PLAIN].alias = "Renamed";
    expect(await s.get(PLAIN)).toEqual(before);
    s.reader.invalidate();
    expect((await s.get(PLAIN))?.alias).toBe("Renamed");
    expect(s.t.rest).toHaveLength(0);
  });

  it("gives the same references snapshot as REST alone", async () => {
    const quick = await setup();
    const slow = await setup();
    const a = await quick.reader.references(quick.read, false);
    const b = await slow.reader.references(slow.read, true);
    expect(a.items).toEqual(b.items);
    expect(a.notes).toEqual(b.notes);
    expect(a.items.some((i) => i.yaml)).toBe(true);
    const automationGets = (s: Awaited<ReturnType<typeof setup>>) => s.t.rest.filter((c) => c.path.includes("/automation/config/")).length;
    expect(automationGets(quick)).toBeLessThan(automationGets(slow) / 2);
  });
});
