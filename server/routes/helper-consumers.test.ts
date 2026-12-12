import { describe, expect, it, vi } from "vitest";
import type { HaClient, RestClient } from "../context.ts";
import { buildHierarchy } from "../model/hierarchy.ts";
import type { SnapItem } from "../references/snapshot.ts";
import { helperConsumersRoutes } from "./helper-consumers.ts";

const HELPER = "binary_sensor.room_motion";
const URL = `/health/helper-consumers/${HELPER}`;
const READ_AT = "2026-12-12T10:00:00.000Z";
const configFor = (id: string) => ({ trigger: [{ trigger: "state", entity_id: id }], data: { private: "config content" } });
const item = (id: string, config: unknown | null): SnapItem => ({
  kind: id.startsWith("automation.") ? "automation" : "script",
  entityId: id,
  id,
  name: "untrusted config alias",
  urlPath: null,
  yaml: config === null,
  editable: config !== null,
  config,
});

function fixture(more = 0) {
  const values = [
    { id: HELPER, state: "off", platform: "group" },
    { id: "light.ordinary", state: "on", platform: "faked" },
    { id: "automation.enabled", state: "on", platform: "automation", config: configFor(HELPER) },
    { id: "automation.off", state: "off", platform: "automation", config: configFor(HELPER) },
    { id: "automation.disabled", state: "off", platform: "automation", config: configFor(HELPER), disabled: true },
    { id: "automation.uncertain", state: "unknown", platform: "automation", config: configFor(HELPER) },
    { id: "automation.offline", state: "unavailable", platform: "automation", config: configFor(HELPER) },
    { id: "automation.unreadable", state: "on", platform: "automation", config: null },
    { id: "automation.no_config_id", state: "on", platform: "automation" },
    { id: "automation.prefix_only", state: "on", platform: "automation", config: configFor(HELPER + "_2") },
    { id: "script.idle", state: "off", platform: "script", config: configFor(HELPER) },
    ...Array.from({ length: more }, (_, i) => ({ id: `automation.extra_${i}`, state: "on", platform: "automation", config: configFor(HELPER) })),
  ];
  const raw = {
    config: {},
    floors: [],
    areas: [],
    devices: [],
    labels: [],
    entities: values.map(({ id, platform, disabled }) => ({ entity_id: id, platform, disabled_by: disabled ? "user" : undefined })),
    states: values.map(({ id, state }) => ({ entity_id: id, state, attributes: { friendly_name: id } })),
  };
  const registryRead = { raw, live: buildHierarchy(raw, READ_AT) };
  const read = vi.fn(async (_fresh: boolean) => ({ read: registryRead, cached: false }));
  const items = values.flatMap(({ id, config }) => (config !== undefined ? [item(id, config)] : []));
  const references = vi.fn(async (_read: unknown, _fresh: boolean) => ({
    takenAt: Date.parse(READ_AT),
    items,
    notes: ["private diagnostics"],
    names: new Map(),
    entryOf: new Map(),
    entryNames: new Map(),
  }));
  const app = helperConsumersRoutes({ ha: {} as HaClient, rest: {} as RestClient, reader: { read, references }, redact: (text) => text });
  return { app, read, references, items, registryRead };
}

describe("helper automation and script references", () => {
  it("finds literal uses, distinguishes states and reports coverage without configuration contents", async () => {
    const { app } = fixture();
    const response = await app.request(URL);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const result = await response.json();
    expect(result).toMatchObject({ ok: true, checkedAt: READ_AT, scanned: 7, unreadable: 2, matched: 6 });
    expect(result.rules[0]).toMatchObject({ entityId: "automation.enabled", status: "enabled" });
    expect(Object.fromEntries(result.rules.map(({ entityId, status }: { entityId: string; status: string }) => [entityId, status]))).toEqual({
      "automation.enabled": "enabled",
      "automation.off": "off",
      "automation.disabled": "disabled",
      "automation.uncertain": "unknown",
      "automation.offline": "unavailable",
      "script.idle": "idle",
    });
    expect(JSON.stringify(result)).not.toMatch(/untrusted config alias|config content|private diagnostics/);
  });

  it("rejects malformed, missing and non-helper IDs before opening configurations", async () => {
    const { app, read, references } = fixture();
    expect((await app.request("/health/helper-consumers/" + "a".repeat(256))).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
    expect((await app.request("/health/helper-consumers/binary_sensor.missing")).status).toBe(404);
    expect((await app.request("/health/helper-consumers/light.ordinary")).status).toBe(404);
    expect(references).not.toHaveBeenCalled();
  });

  it("refreshes both inputs and makes a checked empty result explicit", async () => {
    const { app, read, references, items, registryRead } = fixture();
    await app.request(URL);
    for (const entry of items) if (entry.config) entry.config = configFor("binary_sensor.different");
    const response = await app.request(URL + "?refresh=1");
    expect(read.mock.calls).toEqual([[false], [true]]);
    expect(references.mock.calls).toEqual([
      [registryRead, false],
      [registryRead, true],
    ]);
    expect(await response.json()).toMatchObject({ ok: true, matched: 0, rules: [], scanned: 7, unreadable: 2 });
  });

  it("bounds the returned match list and reports how many matched", async () => {
    const { app } = fixture(35);
    const result = await (await app.request(URL)).json();
    expect(result).toMatchObject({ ok: true, matched: 41 });
    expect(result.rules).toHaveLength(30);
  });
});
