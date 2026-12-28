import { afterEach, describe, expect, it } from "vitest";

import type { HandoverActionResponse, HandoverResponse } from "../../shared/handover.ts";
import { testStore } from "../ai/test-store.ts";
import type { AppContext } from "../context.ts";
import type { HaConfig } from "../ha/rest.ts";
import type { ControlAction } from "../ha/socket.ts";
import { buildHierarchy, type RawRegistry } from "../model/hierarchy.ts";
import { settingsStore } from "../settings.ts";
import { handoverRoutes } from "./handover.ts";
import { draftConfig } from "../../shared/automation-drafts.ts";

const TAXIS = "taxis_motion_lights_study";
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((f) => f()));

function setup() {
  const { store, close } = testStore();
  cleanups.push(close);
  const settings = settingsStore(store.db);
  const motion = (to: string, action: string) => ({
    triggers: [{ trigger: "state", entity_id: "binary_sensor.study_motion", to }],
    actions: [{ action, target: { entity_id: "light.study" } }],
  });
  const configs: Record<string, HaConfig> = {
    [TAXIS]: {
      id: TAXIS,
      alias: "Study motion lights",
      use_blueprint: { path: "taxis/motion_lights.yaml", input: { occupied_entity: "binary_sensor.study_motion", light_target: "light.study" } },
    },
    on_motion: { id: "on_motion", alias: "A on", ...motion("on", "light.turn_on") },
    off_motion: { id: "off_motion", alias: "B off", ...motion("off", "light.turn_off") },
    button: {
      id: "button",
      alias: "C button",
      triggers: [{ trigger: "state", entity_id: "input_button.study" }],
      actions: [{ action: "light.toggle", target: { entity_id: "light.study" } }],
    },
  };
  const t = {
    configs,
    states: { [TAXIS]: "off", on_motion: "on", off_motion: "on", button: "on" } as Record<string, string>,
    calls: [] as string[],
    // Ids that never change state, or whose calls are refused.
    stuck: new Set<string>(),
    refuse: new Set<string>(),
    applying: false,
    // How often the automation configs were read.
    configReads: 0,
    // search/related: how often asked, whether it fails; and whether reads are cached like the real reader's.
    searches: 0,
    searchFails: false,
    keepRead: false,
    warnings: [] as string[],
    settings,
  };
  const raw = (): RawRegistry => {
    const states = [
      { entity_id: "light.study", state: "off", attributes: {} },
      { entity_id: "binary_sensor.study_motion", state: "off", attributes: { device_class: "motion" } },
      { entity_id: "input_button.study", state: "unknown", attributes: {} },
      ...Object.keys(t.states).map((id) => ({ entity_id: `automation.${id}`, state: t.states[id], attributes: t.configs[id] ? { id } : {} })),
    ];
    return {
      config: {},
      floors: [],
      areas: [{ area_id: "study", name: "Study" }],
      devices: [],
      entities: states.map((s) => ({ entity_id: s.entity_id, platform: "demo" })),
      labels: [],
      categories: { automation: [], script: [], scene: [], helpers: [] },
      states,
    } as unknown as RawRegistry;
  };
  let kept: { raw: RawRegistry; live: ReturnType<typeof buildHierarchy> } | null = null;
  const reader = {
    read: async (force?: boolean) => {
      if (!force && t.keepRead && kept) return { read: kept, cached: true };
      const r = raw();
      return { read: (kept = { raw: r, live: buildHierarchy(r, "now") }), cached: false };
    },
    references: async () => ({
      reads: t.configReads++,
      notes: [],
      items: Object.entries(t.configs).map(([id, config]) => ({
        kind: "automation",
        id,
        entityId: `automation.${id}`,
        name: config.alias,
        yaml: false,
        config: structuredClone(config),
      })),
    }),
    readParts: async () => raw(),
    readAfterApply: async () => {},
    invalidate: () => {},
    isApplying: () => t.applying,
    tryBeginApply: () => (t.applying ? false : (t.applying = true)),
    endApply: () => {
      t.applying = false;
    },
  };
  const app = handoverRoutes({
    reader,
    settings,
    changes: { list: () => [] },
    ha: {
      // search/related: the YAML automation, when there is one, uses the light.
      command: async () => {
        t.searches++;
        if (t.searchFails) throw new Error("search failed");
        return { automation: t.states.yaml_one ? ["automation.yaml_one"] : [] };
      },
      act: async ({ service, entityIds }: ControlAction) => {
        const id = entityIds[0].slice("automation.".length);
        t.calls.push(`${id} ${service}`);
        if (t.refuse.has(id)) throw new Error("refused");
        if (!t.stuck.has(id)) t.states[id] = service === "turn_on" ? "on" : "off";
      },
    },
    rest: {
      get: async (_kind: string, id: string) => structuredClone(t.configs[id] ?? null),
      post: async () => {
        throw new Error("A hand-over writes no config.");
      },
    },
    target: { ok: true },
    clock: () => Date.parse("2026-03-01T00:00:00Z"),
    logger: { info() {}, warn: (m: string) => t.warnings.push(m), error() {} },
    errorText: (e: unknown) => (e as Error).message,
    notConfigured: "Home Assistant is not configured.",
  } as unknown as AppContext);

  const rows = async () => {
    const body = (await (await app.request("/handover")).json()) as HandoverResponse;
    if (!body.ok) throw new Error(body.error);
    return body.rows;
  };
  const post = async (body: unknown) => {
    const res = await app.request("/handover", { method: "POST", body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as HandoverActionResponse };
  };
  const goLive = async (standDown = ["on_motion", "off_motion"]) => post({ action: "go-live", automationId: TAXIS, standDown, token: (await rows())[0].token });
  return { t, rows, post, goLive };
}

describe("POST /handover", () => {
  it("reads without writing", async () => {
    const { t, rows } = setup();
    expect((await rows())[0]).toMatchObject({ automationId: TAXIS, status: "ready" });
    expect(t.calls).toEqual([]);
  });

  it("goes live, then hands back, switching in order", async () => {
    const { t, post, goLive } = setup();
    const live = await goLive();
    expect(live).toMatchObject({ status: 200, body: { ok: true, row: { status: "live" } } });
    expect(t.calls).toEqual(["on_motion turn_off", "off_motion turn_off", `${TAXIS} turn_on`]);
    expect(t.states).toEqual({ [TAXIS]: "on", on_motion: "off", off_motion: "off", button: "on" });
    expect(t.settings.handovers()).toMatchObject([{ automationId: TAXIS, state: "live", stoodDown: [{ id: "on_motion" }, { id: "off_motion" }] }]);

    t.calls.length = 0;
    const back = await post({ action: "hand-back", automationId: TAXIS });
    expect(back).toMatchObject({ status: 200, body: { ok: true, row: { status: "ready", handedOver: null } } });
    expect(t.calls).toEqual([`${TAXIS} turn_off`, "on_motion turn_on", "off_motion turn_on"]);
    expect(t.states).toEqual({ [TAXIS]: "off", on_motion: "on", off_motion: "on", button: "on" });
    expect(t.settings.handovers()).toEqual([]);
    expect(t.applying).toBe(false);
  });

  it("switches the first back when the second fails", async () => {
    const { t, goLive } = setup();
    t.refuse.add("off_motion");
    const res = await goLive();
    expect(res).toMatchObject({ status: 502, body: { ok: false } });
    expect(t.calls).toEqual(["on_motion turn_off", "off_motion turn_off", "on_motion turn_on"]);
    expect(t.states).toMatchObject({ on_motion: "on", off_motion: "on", [TAXIS]: "off" });
    expect(t.settings.handovers()).toEqual([]);
  });

  it("fails and leaves things as they were when a state never changes", async () => {
    const { t, goLive } = setup();
    t.stuck.add("on_motion");
    const res = await goLive(["on_motion"]);
    expect(res.body.ok).toBe(false);
    expect(t.calls).toEqual(["on_motion turn_off"]);
    expect(t.states).toMatchObject({ on_motion: "on", [TAXIS]: "off" });
    expect(t.settings.handovers()).toEqual([]);
  }, 20_000); // The waits are real here: about five seconds.

  it("refuses a stale token, and while an Apply runs", async () => {
    const { t, rows, post } = setup();
    const { token } = (await rows())[0];
    t.configs.on_motion.alias = "Edited";
    expect((await post({ action: "go-live", automationId: TAXIS, standDown: [], token })).status).toBe(409);
    t.applying = true;
    expect((await post({ action: "hand-back", automationId: TAXIS })).status).toBe(409);
    expect(t.applying).toBe(true);
    expect(t.calls).toEqual([]);
  });

  it("warns about an initial_state that a restart would apply, and leaves the config alone", async () => {
    const { t, rows, goLive } = setup();
    t.configs.on_motion.initial_state = true;
    t.configs[TAXIS].initial_state = false;
    expect((await rows())[0].warnings).toEqual([expect.stringContaining("Study motion lights"), expect.stringContaining("A on")]);
    expect((await goLive(["on_motion"])).body.ok).toBe(true);
    expect(t.configs.on_motion.initial_state).toBe(true);
  });

  it("lets a Taxis automation switched on by hand go live, and warns until then", async () => {
    const { t, rows, goLive } = setup();
    t.states[TAXIS] = "on";
    expect((await rows())[0]).toMatchObject({
      status: "live",
      warnings: ["“A on”, “B off” also control these lights right now; they and this automation are all on."],
    });
    expect((await goLive([])).status).toBe(409);
    expect(t.calls).toEqual([]);
    expect(await goLive()).toMatchObject({ status: 200, body: { ok: true, row: { status: "live", warnings: [] } } });
    expect(t.calls).toEqual(["on_motion turn_off", "off_motion turn_off"]);
    expect((await goLive([])).status).toBe(409); // With a record it is already live.
  });

  it("leaves a Taxis automation switched on by hand on when going live fails", async () => {
    const { t, goLive } = setup();
    t.states[TAXIS] = "on";
    t.refuse.add("off_motion");
    expect((await goLive()).body.ok).toBe(false);
    expect(t.calls).toEqual(["on_motion turn_off", "off_motion turn_off", "on_motion turn_on"]);
    expect(t.states).toMatchObject({ [TAXIS]: "on", on_motion: "on", off_motion: "on" });
    expect(t.settings.handovers()).toEqual([]);
  }, 20_000);

  it("switches a YAML automation without an id by its entity id", async () => {
    const { t, rows, goLive } = setup();
    t.states.yaml_one = "on";
    expect((await rows())[0].others).toContainEqual(expect.objectContaining({ id: null, entityId: "automation.yaml_one", editable: false, match: "unsure" }));
    expect((await goLive(["automation.yaml_one"])).body.ok).toBe(true);
    expect(t.calls).toEqual(["yaml_one turn_off", `${TAXIS} turn_on`]);
    expect(t.settings.handovers()[0].stoodDown).toEqual([{ id: "automation.yaml_one", name: "automation.yaml_one" }]);
  });

  it("says when a search failed, asks that one again, and keeps the answers it got", async () => {
    const { t, rows } = setup();
    t.states.yaml_one = "on";
    t.configs[TAXIS].use_blueprint = {
      path: "taxis/motion_lights.yaml",
      input: { occupied_entity: "binary_sensor.study_motion", light_target: ["light.study", "light.other"] },
    };
    t.searchFails = true;
    t.keepRead = true;
    const unanswered = expect.stringContaining("didn't answer");
    expect((await rows())[0].warnings).toContainEqual(unanswered);
    expect((await rows())[0].warnings).toContainEqual(unanswered);
    expect(t.searches).toBe(4);
    expect(t.warnings).toHaveLength(1);
    t.searchFails = false;
    expect((await rows())[0].warnings).not.toContainEqual(unanswered);
    await rows();
    expect(t.searches).toBe(6);
  });

  it("switches one whose YAML id has spaces", async () => {
    const { t, goLive } = setup();
    t.configs["study lamp"] = { ...t.configs.on_motion, id: "study lamp", alias: "D spaced" };
    t.states["study lamp"] = "on";
    expect((await goLive(["study lamp"])).body.ok).toBe(true);
    expect(t.calls).toEqual(["study lamp turn_off", `${TAXIS} turn_on`]);
  });

  it("reads the configs once to go live, not again afterwards", async () => {
    const { t, rows, post } = setup();
    const { token } = (await rows())[0];
    t.configReads = 0;
    const res = await post({ action: "go-live", automationId: TAXIS, standDown: ["on_motion"], token });
    expect(res.body).toMatchObject({ ok: true, row: { status: "live" } });
    expect(t.configReads).toBe(1);
  });

  it("refuses a button, itself, an unlisted automation and an unreadable body", async () => {
    const { t, post, goLive } = setup();
    for (const id of ["button", TAXIS, "other"]) expect((await goLive([id])).status).toBe(400);
    for (const body of [
      null,
      { action: "go-live", automationId: TAXIS, standDown: [] },
      { action: "go-live", automationId: TAXIS, standDown: ["on_motion", "on_motion"], token: "x" },
      { action: "hand-back", automationId: "on_motion" },
      { action: "hand-back", automationId: TAXIS, extra: 1 },
    ])
      expect((await post(body)).status).toBe(400);
    expect((await post({ action: "hand-back", automationId: TAXIS })).status).toBe(409);
    expect(t.calls).toEqual([]);
    expect(t.applying).toBe(false);
  });
});

describe("Go live and a draft", () => {
  const DRAFT = "taxis_draft_0123456789abcdef";

  it("refuses its id, gives it no row, and never switches it", async () => {
    const { t, rows, post } = setup();
    t.configs[DRAFT] = draftConfig(DRAFT, {
      version: 1,
      alias: "Evening",
      enabled: true,
      triggers: [{ type: "state", entityId: "binary_sensor.study_motion", to: "on" }],
      conditions: [],
      actions: [{ type: "service", service: "light.turn_on", entityId: "light.study", data: {} }],
      expected: null,
    });
    t.states[DRAFT] = "on";
    const [row, ...rest] = await rows();
    expect(rest).toEqual([]);
    expect(row.automationId).toBe(TAXIS);
    expect(row.others.map((o) => o.id)).not.toContain(DRAFT);
    expect(row.warnings).toContain(
      "“Evening”, made from a description, also controls these lights and is switched on. You can switch it off under Automations, Describe.",
    );
    for (const body of [
      { action: "go-live", automationId: DRAFT, standDown: [], token: "x" },
      { action: "hand-back", automationId: DRAFT },
      { action: "go-live", automationId: TAXIS, standDown: [DRAFT], token: row.token },
    ])
      expect((await post(body)).status, JSON.stringify(body)).toBe(400);
    expect(t.calls).toEqual([]);
  });
});
