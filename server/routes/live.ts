import { Hono } from "hono";
import { streamSSE } from "hono/streaming";

import type { AppContext } from "../context.ts";
import type { HaSocket } from "../ha/socket.ts";
import { mergeDelta } from "../../shared/live.ts";
import { liveStates, type LiveEvent } from "../live/states.ts";
import type { Read } from "../ha/reader.ts";

export const MAX_STREAMS = 20;
export const PING_MS = 20_000;
export const STALL_MS = 30_000;

const enabled = (read: Read) =>
  Object.values(read.live.entities)
    .filter((e) => !e.disabled)
    .map((e) => e.entityId);

// GET /api/live: the home's states as Server-Sent Events. Read-only. The page
// uses EventSource, which sends no custom header; a page elsewhere can't read
// the stream, since no CORS header lets it.
export function liveRoutes(ctx: AppContext, ha: Pick<HaSocket, "subscribe" | "command"> | null, pingMs = PING_MS, stallMs = STALL_MS): Hono {
  const app = new Hono();
  const store =
    ha &&
    liveStates({
      subscribe: ha.subscribe.bind(ha),
      check: () => ha.command("get_config"),
      entityIds: async () => enabled((await ctx.reader.read(false)).read),
      latest: () => {
        const read = ctx.reader.lastRead?.();
        return read ? { read, ids: enabled(read) } : null;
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
    // HEAD is answered through this route and its body never read: open nothing for it.
    if (c.req.raw.method === "HEAD") return c.body(null, 200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    if (open >= MAX_STREAMS) return c.json({ ok: false, error: "Too many pages are following the home. Close one and try again." }, 503);
    open += 1;
    const res = streamSSE(c, async (stream) => {
      let done!: () => void;
      const ending = new Promise<void>((resolve) => (done = resolve));
      let ended = false;
      let leave: (() => void) | undefined;
      let ping: ReturnType<typeof setInterval> | undefined;
      // Every way out comes here, and gives the place back once.
      const end = () => {
        if (ended) return;
        ended = true;
        clearInterval(ping);
        leave?.();
        open -= 1;
        done();
      };

      // One write at a time. What comes meanwhile waits, the changes merged into
      // one, so a page that stops reading doesn't pile them up here.
      const waiting: (LiveEvent | { type: "ping" })[] = [];
      let writing = false;
      async function pump() {
        writing = true;
        while (!ended && waiting.length) {
          const { type, ...data } = waiting.shift()!;
          // Too long: close, and the page connects again for a fresh snapshot.
          const stalled = setTimeout(() => {
            end();
            stream.abort();
          }, stallMs);
          await stream.writeSSE({ event: type, data: JSON.stringify(data) });
          clearTimeout(stalled);
        }
        writing = false;
      }
      function send(event: LiveEvent | { type: "ping" }) {
        const last = waiting.at(-1);
        if (event.type === "snapshot") waiting.length = 0;
        if (event.type === "delta" && last?.type === "delta") waiting[waiting.length - 1] = { type: "delta", ...mergeDelta(last, event) };
        else waiting.push(event);
        if (!writing) void pump();
      }

      stream.onAbort(end);
      if (stream.aborted) return end();
      leave = store.join(send);
      // An event, not a comment: it keeps Ingress's proxy from closing a quiet
      // stream, and tells the page that the stream still lives.
      ping = setInterval(() => void (writing || send({ type: "ping" })), pingMs);
      await ending;
    });
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("X-Accel-Buffering", "no");
    return res;
  });

  return app;
}
