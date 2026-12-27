import { Hono } from "hono";
import { streamSSE } from "hono/streaming";

import type { AppContext } from "../context.ts";
import type { HaSocket } from "../ha/socket.ts";
import { liveStates } from "../live/states.ts";

export const MAX_STREAMS = 20;
export const PING_MS = 20_000;

// GET /api/live: the home's states as Server-Sent Events. Read-only. The page
// uses EventSource, which sends no custom header; a page elsewhere can't read
// the stream, since no CORS header lets it.
export function liveRoutes(ctx: AppContext, ha: Pick<HaSocket, "subscribe" | "command"> | null, pingMs = PING_MS): Hono {
  const app = new Hono();
  const store =
    ha &&
    liveStates({
      subscribe: ha.subscribe.bind(ha),
      check: () => ha.command("get_config"),
      entityIds: async () => {
        const { read } = await ctx.reader.read(false);
        return Object.values(read.live.entities)
          .filter((e) => !e.disabled)
          .map((e) => e.entityId);
      },
      errorText: (e) => {
        const message = ctx.errorText(e);
        ctx.logger.warn(`Live states stopped: ${message}`);
        return message;
      },
    });
  let open = 0;

  app.get("/live", (c) => {
    // Another site's page can't read the stream, but mustn't hold one open either.
    if (c.req.header("sec-fetch-site") === "cross-site") return c.json({ ok: false, error: "Open Taxis itself to follow the home." }, 403);
    if (!store) return c.json({ ok: false, error: ctx.notConfigured }, 503);
    if (open >= MAX_STREAMS) return c.json({ ok: false, error: "Too many pages are following the home. Close one and try again." }, 503);
    open += 1;
    const res = streamSSE(c, async (stream) => {
      let done!: () => void;
      const aborted = new Promise<void>((resolve) => (done = resolve));
      const leave = store.join(({ type, ...data }) => void stream.writeSSE({ event: type, data: JSON.stringify(data) }));
      // A comment keeps Ingress's proxy from closing a quiet stream.
      const ping = setInterval(() => void stream.write(": ping\n\n"), pingMs);
      stream.onAbort(() => {
        clearInterval(ping);
        leave();
        open -= 1;
        done();
      });
      await aborted;
    });
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("X-Accel-Buffering", "no");
    return res;
  });

  return app;
}
