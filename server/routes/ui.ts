import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The built web UI. Asset paths are relative, so the same files work at "/" in
// development and under Ingress's /api/hassio_ingress/<token>/ prefix.
export function uiRoutes(webRoot: string): Hono {
  const app = new Hono();
  // Only the files under assets/ carry a hash in their name (vite), so only they
  // may be kept. The rest, index.html first, is asked again every time, or a
  // browser keeps showing the previous version after an update.
  app.use("*", async (c, next) => {
    await next();
    if (!c.req.path.startsWith("/assets/")) c.header("Cache-Control", "no-cache");
    else c.header("Cache-Control", c.res.ok ? "public, max-age=31536000, immutable" : "no-store");
  });
  app.use("/*", serveStatic({ root: webRoot }));
  // A file of an earlier version: say so, rather than answer with index.html.
  app.get("/assets/*", (c) => c.text("Not found", 404));
  app.get("*", (c) => {
    try {
      return c.html(readFileSync(join(webRoot, "index.html"), "utf8"));
    } catch {
      return c.text("The web UI is not built. Run `npm run build`, or use `npm run dev`.", 404);
    }
  });
  return app;
}
