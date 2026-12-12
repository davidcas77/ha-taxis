import { ENTITY_ID_RE } from "../../shared/changes.ts";
import { MAX_MOTION_MEMBERS, MAX_MOTION_WINDOW_MS } from "../../shared/motion-group-observation.ts";

const HISTORY_PATH = "/history/period/";
const MAX_REPLY_BYTES = 512 * 1024;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function canonicalUtc(value: string): number {
  const parsed = UTC.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
}

export const validMotionEntityId = (id: string) => id.startsWith("binary_sensor.") && id.length <= 255 && ENTITY_ID_RE.test(id);

export function motionHistoryPath(ids: string[], from: string, until: string): string {
  const query = new URLSearchParams({
    filter_entity_id: ids.join(","),
    end_time: until,
    minimal_response: "1",
    no_attributes: "1",
  });
  return `${HISTORY_PATH}${encodeURIComponent(from)}?${query}`;
}

export function isMotionHistoryPath(path: string): boolean {
  if (!path.startsWith(HISTORY_PATH) || path.length > 2600) return false;
  const [stamp, query, extra] = path.slice(HISTORY_PATH.length).split("?");
  if (!stamp || !query || extra !== undefined) return false;
  let from: string;
  try {
    from = decodeURIComponent(stamp);
  } catch {
    return false;
  }
  const params = new URLSearchParams(query);
  const ids = params.get("filter_entity_id")?.split(",") ?? [];
  const until = params.get("end_time") ?? "";
  const span = canonicalUtc(until) - canonicalUtc(from);
  return (
    ids.length >= 2 &&
    ids.length <= MAX_MOTION_MEMBERS + 1 &&
    new Set(ids).size === ids.length &&
    ids.every(validMotionEntityId) &&
    span > 0 &&
    span <= MAX_MOTION_WINDOW_MS &&
    path === motionHistoryPath(ids, from, until)
  );
}

export async function boundedHistoryReply(res: Response): Promise<{ status: number; body: unknown }> {
  if (res.status !== 200 || !res.body) {
    await res.body?.cancel();
    return { status: res.status, body: null };
  }
  if (Number(res.headers.get("content-length")) > MAX_REPLY_BYTES) {
    await res.body.cancel();
    return { status: 413, body: null };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_REPLY_BYTES) {
      await reader.cancel();
      return { status: 413, body: null };
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    return { status: res.status, body: JSON.parse(text + decoder.decode()) as unknown };
  } catch {
    return { status: res.status, body: null };
  }
}
