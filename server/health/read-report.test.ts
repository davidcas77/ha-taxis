import { expect, it, vi } from "vitest";
import { EMPTY_INVENTORY } from "../../shared/inventory.ts";
import { DEFAULT_NAMING } from "../../shared/naming.ts";
import { EMPTY_PARAMETERS } from "../../shared/parameters.ts";
import type { Change } from "../../shared/types.ts";
import { buildHierarchy, type RawRegistry } from "../model/hierarchy.ts";
import { readHealthReport } from "./read-report.ts";

it("keeps a missing group member in live monitoring until Home Assistant changes", async () => {
  const group = "light.living_all";
  const member = "light.lamp";
  const iso = "2026-12-12T10:00:00.000Z";
  const raw: RawRegistry = {
    config: {},
    floors: [],
    areas: [{ area_id: "living_room", name: "Living room" }],
    labels: [],
    devices: [],
    entities: [
      { entity_id: group, platform: "group", area_id: "living_room", config_entry_id: "entry" },
      { entity_id: member, platform: "demo", area_id: "living_room" },
    ],
    states: [
      { entity_id: group, state: "off", attributes: { entity_id: [member, "light.missing"] } },
      { entity_id: member, state: "off", attributes: {} },
    ],
  };
  const pending: Change = {
    id: 1,
    kind: "helper",
    op: "update",
    targetId: group,
    scope: null,
    createdAt: iso,
    before: { entities: [member, "light.missing"] },
    after: { entities: [member] },
  };
  const ctx = {
    reader: {
      read: async () => ({ read: { raw, live: buildHierarchy(raw, iso) }, cached: false }),
      references: vi.fn(async () => ({ takenAt: Date.parse(iso), items: [], notes: [], names: new Map(), entryOf: new Map(), entryNames: new Map() })),
      blueprints: vi.fn(async () => ({})),
    },
    settings: {
      inventory: () => EMPTY_INVENTORY,
      parameters: () => EMPTY_PARAMETERS,
      naming: () => ({ ...DEFAULT_NAMING, areaCodes: { living_room: "living" } }),
    },
    changes: { list: () => [pending] },
    clock: () => Date.parse(iso),
  };
  const hasFinding = async (scope: "full" | "reporting") => {
    const { report } = await readHealthReport(ctx, false, {}, scope);
    return report.findings.some(({ id }) => id === `groups:${group}`);
  };
  expect(await hasFinding("reporting")).toBe(true);
  expect(ctx.reader.references).not.toHaveBeenCalled();
  expect(ctx.reader.blueprints).not.toHaveBeenCalled();
  expect(await hasFinding("full")).toBe(false);
  raw.states[0].attributes!.entity_id = [member];
  expect(await hasFinding("reporting")).toBe(false);
});
