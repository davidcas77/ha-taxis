import { afterEach, describe, expect, it, vi } from "vitest";
import { buildMockRegistry } from "../../scripts/mock-ha-core.ts";
import { testStore } from "../ai/test-store.ts";
import { createApp } from "../app.ts";
import { applyHistory } from "../changes/history.ts";
import { changeStore } from "../changes/store.ts";
import { assertReadCommand, assertWriteCommand } from "../ha/socket.ts";
import { fakeHa } from "../references/fake-ha.ts";
import { settingsStore } from "../settings.ts";

const TOKEN = "synthetic_example_token";
const PATH = "/api/health/repairs";
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function setup(readRepairs: () => unknown) {
  const { store, close } = testStore();
  cleanups.push(close);
  const fake = fakeHa(buildMockRegistry());
  const reads = vi.fn(readRepairs);
  const command = fake.ha.command;
  fake.ha.command = async <T>(type: string, payload?: Record<string, unknown>) => {
    if (type !== "repairs/list_issues") return command<T>(type, payload);
    expect(payload).toBeUndefined();
    return reads() as T;
  };
  const app = createApp({
    mode: "dev",
    version: "test",
    target: { ok: true, target: { wsUrl: "ws://ha.test/api/websocket", restUrl: "http://ha.test/api", token: TOKEN, mode: "dev" } },
    ha: fake.ha,
    rest: fake.api,
    db: store.db,
    settings: settingsStore(store.db),
    changes: changeStore(store.db),
    history: applyHistory(store.db),
    clock: Date.now,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    webRoot: null,
  });
  return { app, fake, reads };
}

describe("Home Assistant Repairs health read", () => {
  it("returns only bounded summaries for active issues, with no private fields or write", async () => {
    const warning = { domain: "mqtt", severity: "warning", translation_key: "migration_needed" };
    const { app, fake, reads } = setup(() => ({
      issues: [
        ...Array.from({ length: 60 }, () => warning),
        { domain: "sensor", severity: "error", ignored: true, translation_key: "dismissed_issue" },
        { domain: "sensor", severity: "error", dismissed_version: "2026.1.0" },
        { domain: TOKEN, severity: "critical" },
        { domain: "mqtt", severity: "critical", translation_key: TOKEN },
        { domain: "mqtt", severity: "fake", translation_key: "fake_severity" },
        { domain: "https://example.test/hidden", severity: "warning" },
        { domain: "x".repeat(65), severity: "warning" },
        {
          domain: "homeassistant",
          severity: "critical",
          created: "2026-01-03T10:00:00.123456+00:00",
          is_fixable: true,
          translation_key: "config_entry_reauth",
          issue_id: "do_not_forward",
          learn_more_url: "https://example.test/private-link",
          translation_placeholders: { instance: "private-instance" },
          data: { secret: "private-data" },
        },
      ],
    }));

    const res = await app.request(`${PATH}?type=repairs/ignore_issue`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, total: 62 });
    expect(body.repairs).toHaveLength(50);
    expect(body.repairs[0]).toEqual({
      domain: "homeassistant",
      severity: "critical",
      title: "Config entry reauth",
      fixable: true,
      createdAt: "2026-01-03T10:00:00.123Z",
    });
    expect(body.repairs[1]).toEqual({ domain: "mqtt", severity: "critical", title: "Repair needed", fixable: false, createdAt: null });
    expect(JSON.stringify(body)).not.toMatch(/synthetic_example_token|dismissed_issue|do_not_forward|private-(data|link|instance)/);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(fake.writes()).toEqual({ ws: [], rest: [] });
  });

  it("keeps permission failures separate from the Health report and hides the upstream error", async () => {
    const { app, fake } = setup(() => {
      throw Object.assign(new Error(`Upstream echoed ${TOKEN} and private values.`), { code: "unauthorized" });
    });
    const res = await app.request(PATH);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ ok: false, error: expect.stringContaining("denied access") });
    const taxis = await app.request("/api/health/report");
    expect(taxis.status).toBe(200);
    expect(await taxis.json()).toMatchObject({ ok: true, report: { findings: expect.any(Array) } });
    expect(fake.writes()).toEqual({ ws: [], rest: [] });
  });

  it("distinguishes an empty list from unsupported or malformed responses", async () => {
    const empty = setup(() => ({ issues: [] }));
    expect(await (await empty.app.request(PATH)).json()).toEqual({ ok: true, repairs: [], total: 0 });
    const malformed = setup(() => ({}));
    expect(await (await malformed.app.request(PATH)).json()).toEqual({ ok: false, error: expect.stringContaining("unreadable") });
    const unsupported = setup(() => {
      throw Object.assign(new Error("unknown upstream error"), { code: "unknown_command" });
    });
    expect(await (await unsupported.app.request(PATH)).json()).toEqual({ ok: false, error: expect.stringContaining("does not provide") });
  });

  it("only allows the payload-free read at the socket and supplies no mutation route", async () => {
    const { app, fake, reads } = setup(() => ({ issues: [] }));
    expect((await app.request(PATH, { method: "POST", headers: { "x-taxis-request": "1" } })).status).toBe(404);
    expect(reads).not.toHaveBeenCalled();
    expect(fake.writes()).toEqual({ ws: [], rest: [] });
    expect(() => assertReadCommand("repairs/list_issues")).not.toThrow();
    expect(() => assertReadCommand("repairs/list_issues", { domain: "mqtt" })).toThrow(/extra fields/);
    for (const type of ["repairs/ignore_issue", "repairs/get_issue_data", "repairs/issues/fix"]) {
      expect(() => assertReadCommand(type)).toThrow();
      expect(() => assertWriteCommand(type)).toThrow();
    }
  });
});
