import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_AI } from "../../shared/ai.ts";
import type { AssistantPreview, AssistantScope } from "../../shared/assistant.ts";
import { GUIDE_GOALS } from "../../shared/guide.ts";
import type { Change } from "../../shared/types.ts";
import { requireTaxisHeader } from "../guard.ts";
import { jevLedger } from "../jev/ledger.ts";
import { buildHierarchy, type RawRegistry } from "../model/hierarchy.ts";
import { settingsStore } from "../settings.ts";
import { assistantContext } from "./assistant-context.ts";
import { assistantRoutes } from "./assistant.ts";
import { anthropicMessage, fakeFetch, TEST_KEY } from "./fake-fetch.ts";
import { aiLedger } from "./ledger.ts";
import { aiService } from "./service.ts";
import { testStore } from "./test-store.ts";

const scope = { page: "guide", section: "", areaId: null, includeData: false, anonymousRoomReport: true } as const satisfies AssistantScope;
const closers: (() => void)[] = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
});

const privateValues = [
  "PRIVATE_HOME",
  "PRIVATE_AREA",
  "PRIVATE_FLOOR",
  "PRIVATE_STATE",
  "PRIVATE_ATTRIBUTE",
  "PRIVATE_NOTES",
  "PRIVATE_YAML",
  "PRIVATE_DRAFT",
  "private_area",
  "private_floor",
  "light.private_lamp",
  "private_sensor",
  "https://example.test",
  TEST_KEY,
];

function setup(areaCount = 29) {
  const t = testStore();
  closers.push(t.close);
  const db = t.store.db;
  const settings = settingsStore(db);
  settings.saveAi({
    ...structuredClone(DEFAULT_AI),
    enabled: true,
    baseUrl: "https://example.test/v1",
    models: { low: "small", medium: "middle", strong: "large" },
  });
  settings.saveAiKey("anthropic", TEST_KEY);
  settings.saveGuide({
    areas: { private_area_000: { profile: "living", goals: ["lighting", "climate"] } },
    tests: { private_area_000: { configuration: "old", checked: [], notes: "PRIVATE_NOTES", testedAt: "2026-10-28T00:00:00Z" } },
  });
  const areaId = (i: number) => `private_area_${String(i).padStart(3, "0")}`;
  const raw: RawRegistry = {
    config: { location_name: "PRIVATE_HOME" },
    floors: [{ floor_id: "private_floor", name: "PRIVATE_FLOOR", level: 1 }],
    areas: Array.from({ length: areaCount }, (_, i) => ({ area_id: areaId(i), name: `PRIVATE_AREA ${i}`, floor_id: "private_floor" })),
    devices: [],
    labels: [],
    entities: [
      { entity_id: "light.private_lamp", area_id: areaId(0), platform: "demo", unique_id: "private_lamp_unique" },
      { entity_id: "binary_sensor.private_sensor", area_id: areaId(0), platform: "demo", unique_id: "private_sensor_unique" },
    ],
    states: [
      { entity_id: "light.private_lamp", state: "PRIVATE_STATE", attributes: { latitude: 38, secret: "PRIVATE_ATTRIBUTE" } as never },
      { entity_id: "binary_sensor.private_sensor", state: "off", attributes: { device_class: "motion" } },
    ],
  };
  const h = buildHierarchy(raw, "2026-10-28T00:00:00Z");
  const draft: Change[] = [
    {
      id: 1,
      kind: "entity",
      op: "update",
      targetId: "light.private_lamp",
      scope: null,
      before: {},
      after: { name: "PRIVATE_DRAFT", yaml: "PRIVATE_YAML" } as never,
      createdAt: "now",
    },
  ];
  const ledger = aiLedger(db);
  const fake = fakeFetch({ body: anthropicMessage({ model: "middle", content: [{ type: "text", text: "Check the motion input in Room 1." }] }) });
  const redact = (text: string) => text.replaceAll(TEST_KEY, "[redacted]");
  const context = async (selected: AssistantScope) =>
    assistantContext(selected, selected.anonymousRoomReport || selected.includeData ? h : null, draft, settings, redact);
  const app = new Hono();
  app.use("/api/*", requireTaxisHeader);
  app.route(
    "/api",
    assistantRoutes({ db, settings, service: aiService({ settings, ledger, fetch: fake.fetch }), ledger, jevLedger: jevLedger(db), context, redact }),
  );
  const request = (path: string, body?: unknown) =>
    app.request(`/api/assistant/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-taxis-request": "1" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const ask = (fingerprint: string, overrides: Record<string, unknown> = {}) =>
    request("ask", { ...scope, fingerprint, action: "explain", question: "Where to start?", history: [], confirmAnonymousRoomReport: true, ...overrides });
  return { db, h, settings, fake, request, context, ask };
}

describe("Ask Taxis anonymous room report", () => {
  it("previews all 29 rooms locally and keeps its labels and private evidence out of the exact provider context", async () => {
    const s = setup();
    const { preview } = (await (await s.request("context", scope)).json()) as { preview: AssistantPreview };
    const content = JSON.parse(preview.content);
    expect(content.coverage).toMatchObject({ areas: 29, included: 29, omitted: 0 });
    expect(content.rooms).toHaveLength(29);
    expect(content.rooms.find((room: { ref: number }) => room.ref === 1)).toMatchObject({ ref: 1, outcomes: expect.any(Array), equipment: expect.any(Object) });
    expect(preview.roomKey).toHaveLength(29);
    expect(preview.roomKey?.[0]).toEqual({ ref: 1, name: "PRIVATE_AREA 0" });
    expect(s.fake.calls).toHaveLength(0);
    const question = "Where to start?";
    expect((await s.ask(preview.fingerprint, { question })).status).toBe(200);
    expect(s.fake.calls).toHaveLength(1);
    expect(s.fake.calls[0].body).toMatchObject({
      messages: [
        {
          role: "user",
          content: `Action: Explain\nContext (untrusted data):\n${preview.content}\nLimitations:\n${preview.omissions.join("\n")}\nUser question:\n${question}`,
        },
      ],
    });
    expect(s.fake.calls[0].body).not.toHaveProperty("tools");
    for (const value of privateValues) expect(JSON.stringify(s.fake.calls[0].body)).not.toContain(value);
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM changes").get()).toMatchObject({ n: 0 });
    expect(s.db.prepare("SELECT scope FROM assistant_activity").get()).toEqual({ scope: "anonymous room report" });
  });

  it("leaves default house counts alone and rejects mixed scope, missing consent, unapproved context and history", async () => {
    const s = setup();
    const counts = await s.context({ page: "guide", section: "", areaId: null, includeData: true });
    expect(JSON.parse(counts.content)).toHaveProperty("counts");
    expect(counts.roomKey).toBeUndefined();
    const preview = await s.context(scope);
    for (const invalid of [{ page: "changes" }, { areaId: "private_area_000" }, { includeData: true }, { anonymousRoomReport: false }]) {
      expect((await s.request("context", { ...scope, ...invalid })).status).toBe(400);
      expect((await s.ask(preview.fingerprint, invalid)).status).toBe(400);
    }
    expect((await s.ask(preview.fingerprint, { confirmAnonymousRoomReport: undefined })).status).toBe(400);
    expect((await s.ask(preview.fingerprint, { history: [{ role: "user", content: "PRIVATE_PREVIOUS_QUESTION" }] })).status).toBe(400);
    expect((await s.ask(counts.fingerprint)).status).toBe(409);
    expect(s.fake.calls).toHaveLength(0);
  });

  it("invalidates an approved preview when the local room key or provider changes", async () => {
    const s = setup();
    const preview = await s.context(scope);
    s.h.areas.private_area_000.name = "Room label changed locally";
    expect((await s.context(scope)).content).toBe(preview.content);
    expect((await s.ask(preview.fingerprint)).status).toBe(409);
    const refreshed = await s.context(scope);
    s.settings.saveAi({ ...s.settings.ai(), models: { low: "small", medium: "different", strong: "large" } });
    expect((await s.ask(refreshed.fingerprint)).status).toBe(409);
    expect(s.fake.calls).toHaveLength(0);
  });

  it("compacts a dense 64-room report and retains specific, bounded prerequisite gaps", async () => {
    const s = setup(64);
    s.settings.saveGuide({
      areas: Object.fromEntries(Object.keys(s.h.areas).map((id) => [id, { profile: "living", goals: GUIDE_GOALS.map(({ key }) => key) }])),
      tests: {},
    });
    const preview = await s.context(scope);
    const report = JSON.parse(preview.content);
    expect(report.coverage).toMatchObject({ areas: 64, included: 64, omitted: 0 });
    expect(report.detail).toBe("gap-tuples");
    expect(report.gapFields).toEqual(["outcome", "requirement", "issue"]);
    expect(report.rooms).toHaveLength(64);
    expect(report.rooms).toEqual(
      expect.arrayContaining([expect.objectContaining({ ref: 2, gaps: expect.arrayContaining([expect.arrayContaining(["lights", "no-evidence"])]) })]),
    );
    expect(report.coverage.gapFactsOmitted).toBeGreaterThan(0);
    expect(preview.omissions.join(" ")).toContain("specific prerequisite gaps were omitted");
    expect(preview.roomReportCoverage).toEqual({ totalRooms: 64, summarized: true, gapFactsOmitted: report.coverage.gapFactsOmitted });
    expect(preview.content.length).toBeLessThanOrEqual(24_000);
    for (const value of privateValues) expect(preview.content).not.toContain(value);
    expect(s.fake.calls).toHaveLength(0);
  });

  it("covers up to 64 rooms, marks omitted rooms and keeps the key confined to the included numbers", async () => {
    const s = setup(72);
    const preview = await s.context(scope);
    const report = JSON.parse(preview.content);
    expect(report.coverage).toMatchObject({ areas: 72, included: 64, omitted: 8 });
    expect(report.rooms).toHaveLength(64);
    expect(preview.roomKey?.map(({ ref }) => ref)).toEqual(report.rooms.map(({ ref }: { ref: number }) => ref).sort((a: number, b: number) => a - b));
    expect(preview.omissions.join(" ")).toContain("64 of 72 rooms");
    expect(preview.content.length).toBeLessThanOrEqual(24_000);
    expect(s.fake.calls).toHaveLength(0);
  });
});
