import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { uiRoutes } from "./ui.ts";

// The built UI and what a browser may keep of it.

const webRoot = mkdtempSync(join(tmpdir(), "taxis-web-"));
mkdirSync(join(webRoot, "assets"));
writeFileSync(join(webRoot, "index.html"), "<!doctype html><p>page</p>");
writeFileSync(join(webRoot, "favicon.svg"), "<svg/>");
writeFileSync(join(webRoot, "assets", "index-abc123.js"), "export {};");
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const ask = async (path: string) => {
  const res = await uiRoutes(webRoot).request(path);
  return { status: res.status, cache: res.headers.get("cache-control"), text: await res.text() };
};

describe("what a browser may keep of the web UI", () => {
  it("keeps a hashed file under assets", async () => {
    expect(await ask("/assets/index-abc123.js")).toMatchObject({ status: 200, cache: "public, max-age=31536000, immutable" });
  });

  it.each(["/", "/index.html", "/some/page", "/favicon.svg"])("asks again for %s", async (path) => {
    expect(await ask(path)).toMatchObject({ status: 200, cache: "no-cache" });
  });

  it("says a file of an earlier version is not there, instead of answering with the page", async () => {
    const res = await ask("/assets/index-old999.js");
    expect(res).toMatchObject({ status: 404, cache: "no-store" });
    expect(res.text).not.toContain("<p>");
  });
});
