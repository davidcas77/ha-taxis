import { describe, expect, it } from "vitest";
import { Hono } from "hono";

import { mergeDelta } from "../../shared/live.ts";
import type { AppContext } from "../context.ts";
import { MAX_STREAMS, liveRoutes } from "./live.ts";

function setup(pingMs?: number, stallMs?: number) {
  let push!: (e: unknown) => void;
  const ctx = {
    reader: {
      read: async () => ({ read: { live: { entities: { a: { entityId: "light.a", disabled: false }, b: { entityId: "light.off", disabled: true } } } } }),
    },
    errorText: (e: unknown) => String(e),
    logger: { warn: () => {} },
    notConfigured: "Home Assistant is not configured.",
  } as unknown as AppContext;
  const asked: unknown[] = [];
  const app = new Hono();
  app.route(
    "/api",
    liveRoutes(
      ctx,
      {
        command: async <T>() => ({}) as T,
        subscribe: async (_type, payload, event) => {
          asked.push(payload);
          push = event;
          queueMicrotask(() => push({ a: { "light.a": { s: "on", a: { entity_picture: "p" }, lc: 1 } } }));
          return () => {};
        },
      },
      pingMs,
      stallMs,
    ),
  );
  return { app, asked, push: (e: unknown) => push(e) };
}

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, text: string) {
  let out = "";
  while (!out.includes(text)) out += new TextDecoder().decode((await reader.read()).value);
  return out;
}

describe("GET /api/live", () => {
  it("streams a snapshot and pings, without the header other requests need", async () => {
    const { app, asked } = setup(5);
    const res = await app.request("/api/live");
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    const reader = res.body!.getReader();
    const text = await readUntil(reader, "event: ping");
    expect(text).toContain('event: snapshot\ndata: {"states":{"light.a":{"s":"on","a":{},"c":1000}}}');
    expect(asked).toEqual([{ entity_ids: ["light.a"] }]);
    await reader.cancel();
  });

  it("refuses a page on another site", async () => {
    const { app, asked } = setup();
    expect((await app.request("/api/live", { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
    expect(asked).toEqual([]);
    const own = await app.request("/api/live", { headers: { "Sec-Fetch-Site": "same-origin" } });
    expect(own.status).toBe(200);
    await own.body!.cancel();
  });

  it("allows 20 streams and frees one when a page leaves", async () => {
    const { app } = setup();
    const open = [];
    for (let i = 0; i < MAX_STREAMS; i++) open.push(await app.request("/api/live"));
    expect((await app.request("/api/live")).status).toBe(503);
    await open[0].body!.cancel();
    const again = await app.request("/api/live");
    expect(again.status).toBe(200);
    for (const res of [...open.slice(1), again]) await res.body!.cancel();
  });

  it("opens nothing for HEAD", async () => {
    const { app, asked } = setup();
    for (let i = 0; i <= MAX_STREAMS; i++) expect((await app.request("/api/live", { method: "HEAD" })).status).toBe(200);
    expect(asked).toEqual([]);
    const res = await app.request("/api/live");
    expect(res.status).toBe(200);
    await res.body!.cancel();
  });

  it("closes a page that stops reading, and gives its place back", async () => {
    const { app, push } = setup(undefined, 20);
    const open = [];
    for (let i = 0; i < MAX_STREAMS; i++) open.push(await app.request("/api/live"));
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await wait(20);
    for (let i = 0; i < 5; i++) {
      push({ c: { "light.a": { "+": { s: String(i) } } } });
      await wait(120);
    }
    const again = await app.request("/api/live");
    expect(again.status).toBe(200);
    for (const res of [...open, again]) await res.body!.cancel().catch(() => {});
  });

  it("says so when Home Assistant is not configured", async () => {
    const app = new Hono();
    app.route("/api", liveRoutes({ notConfigured: "No." } as AppContext, null));
    expect((await app.request("/api/live")).status).toBe(503);
  });
});

describe("changes that wait for a slow page", () => {
  it("become one, the later having the last word", () => {
    const at = (s: string) => ({ s, a: {}, c: 0 });
    expect(mergeDelta({ set: { a: at("1"), b: at("1") }, gone: ["c"] }, { set: { a: at("2"), c: at("2") }, gone: ["b"] })).toEqual({
      set: { a: at("2"), c: at("2") },
      gone: ["b"],
    });
  });
});
