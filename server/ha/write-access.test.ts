import { describe, expect, it, vi } from "vitest";

import { testStore } from "../ai/test-store.ts";
import { createApp } from "../app.ts";
import { applyHistory } from "../changes/history.ts";
import { changeStore } from "../changes/store.ts";
import { resolveHaTarget } from "../config.ts";
import { fakeHa } from "../references/fake-ha.ts";
import { settingsStore } from "../settings.ts";
import { HA_READ_ONLY, homeAssistantWritesAllowed, readOnlyHa, readOnlyRest } from "./write-access.ts";

describe("Home Assistant runtime write access", () => {
  it("allows Supervisor and an explicit, fixed-credential loopback mock only", () => {
    expect(homeAssistantWritesAllowed(resolveHaTarget({ SUPERVISOR_TOKEN: "synthetic-supervisor" }), undefined)).toBe(true);
    const target = (url: string, token: string) => resolveHaTarget({ HA_URL: url, HA_TOKEN: token });
    expect(homeAssistantWritesAllowed(target("http://127.0.0.1:8124", "mock"), "1")).toBe(true);
    expect(homeAssistantWritesAllowed(target("http://127.0.0.1:8124", "mock"), undefined)).toBe(false);
    expect(homeAssistantWritesAllowed(target("http://127.0.0.1:8124", "real-token-fixture"), "1")).toBe(false);
    expect(homeAssistantWritesAllowed(target("http://ha.example.test:8124", "mock"), "1")).toBe(false);
    expect(homeAssistantWritesAllowed(target("http://127.0.0.1:8124/forward", "mock"), "1")).toBe(false);
    expect(homeAssistantWritesAllowed(target("https://127.0.0.1:8124", "mock"), "1")).toBe(false);
  });

  it("preserves permitted reads and blocks each transport write before the fake receives it", async () => {
    const fake = fakeHa();
    const ha = readOnlyHa(fake.ha);
    const rest = readOnlyRest(fake.api);
    await expect(ha.command("get_config")).resolves.toMatchObject({ location_name: "Demo House" });
    await expect(rest.request("GET", "/config/automation/config/missing")).resolves.toMatchObject({ status: 404 });
    await expect(ha.write("config/entity_registry/update", { entity_id: "light.fixture" })).rejects.toThrow(HA_READ_ONLY);
    await expect(rest.request("POST", "/config/automation/config/fixture", {})).rejects.toThrow(HA_READ_ONLY);
    await expect(rest.post("automation", "fixture", {})).rejects.toThrow(HA_READ_ONLY);
    expect(fake.writes()).toEqual({ ws: [], rest: [] });
  });

  it("advertises staged preview and rejects Apply, direct setting and direct assignment requests before writes or local staging", async () => {
    const { store, close } = testStore();
    try {
      const fake = fakeHa();
      const settings = settingsStore(store.db);
      settings.saveGeneral({ reviewChangesBeforeApplying: false });
      const changes = changeStore(store.db);
      const app = createApp({
        mode: "dev",
        version: "test",
        target: resolveHaTarget({ HA_URL: "http://ha.example.test:8123", HA_TOKEN: "synthetic-token" }),
        ha: fake.ha,
        rest: fake.api,
        homeAssistantWrites: false,
        db: store.db,
        settings,
        changes,
        history: applyHistory(store.db),
        clock: Date.now,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        webRoot: null,
      });
      const call = (path: string, method: "PUT" | "POST", body: unknown) =>
        app.request(path, {
          method,
          headers: { "X-Taxis-Request": "1", "content-type": "application/json", "If-Match": "0", "X-Allow-Writes": "1" },
          body: JSON.stringify(body),
        });
      expect(await (await app.request("/api/settings/general")).json()).toMatchObject({
        ok: true,
        general: { reviewChangesBeforeApplying: true },
        directEditingAvailable: false,
      });
      for (const path of ["/api/apply", "/api/direct-changes", "/api/direct-settings"]) {
        const response = await call(`${path}?TAXIS_MOCK_WRITES=1`, "POST", { allowWithoutBackup: true });
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ ok: false, error: HA_READ_ONLY });
      }
      const response = await call("/api/settings/general", "PUT", { reviewChangesBeforeApplying: false });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ ok: false, error: HA_READ_ONLY });
      const button = await call("/api/buttons/assign", "POST", {
        controlId: "fixture_button",
        gestureKey: "single",
        enabled: true,
        allowExisting: false,
        fingerprint: "a".repeat(64),
        changesVersion: changes.version(),
        action: { service: "light.turn_on", entityId: "light.fixture", data: {} },
        settingsRevision: "0",
        previewVersion: "fixture",
      });
      expect(button.status).toBe(403);
      expect(await button.json()).toEqual({ ok: false, error: HA_READ_ONLY });
      expect(settings.general().reviewChangesBeforeApplying).toBe(false);
      expect(changes.list()).toEqual([]);
      expect(fake.writes()).toEqual({ ws: [], rest: [] });
      expect(fake.ws).toEqual([]);
    } finally {
      close();
    }
  });
});
