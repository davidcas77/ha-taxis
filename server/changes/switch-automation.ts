import { isDraftId } from "../../shared/automation-drafts.ts";
import { READS, type FreshRead } from "../ha/registry.ts";
import { SlowService, type HaSocket } from "../ha/socket.ts";

// Switching one automation on or off: automation.turn_on / turn_off, then waiting
// for the state to say so. Its config is not touched.
//
// `key` is the automation's config id, or its entity id when it has none (written
// in YAML without an id).

export type SwitchIO = {
  ha: Pick<HaSocket, "act">;
  readFresh: FreshRead;
  // Waiting for Home Assistant to catch up; tests make it instant.
  sleep?: (ms: number) => Promise<void>;
};

export type AutomationState = "on" | "off" | "unavailable" | "gone" | "unknown";

export type Switched = {
  ok: boolean;
  // The service was called, so switching back may be needed.
  wrote: boolean;
  // The state afterwards, as far as it could be read.
  state: AutomationState;
  // The call got no answer: it may still happen after this.
  late?: boolean;
  message: string;
};

const ATTEMPTS = 10;
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function switchAutomation(io: SwitchIO, key: string, name: string, on: boolean): Promise<Switched> {
  // On goes through Changes only, so that the draft is checked against the house.
  if (on && isDraftId(key))
    return { ok: false, wrote: false, state: "unknown", message: `“${name}” was made from a description. Switch it on under Automations, Describe.` };
  const want = on ? "on" : "off";
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let entityId = "";
  const readState = async (): Promise<AutomationState> => {
    try {
      const { states } = await io.readFresh(READS.states);
      const found = states.find(
        (s) => s.entity_id.startsWith("automation.") && ((s.attributes as { id?: unknown } | undefined)?.id === key || s.entity_id === key),
      );
      if (!found) return "gone";
      entityId = found.entity_id;
      return found.state === "on" || found.state === "off" ? found.state : "unavailable";
    } catch {
      return "unknown";
    }
  };

  let state = await readState();
  if (state === want) return { ok: true, wrote: false, state, message: `“${name}” was already ${want}.` };
  if (state === "gone") return { ok: false, wrote: false, state, message: `“${name}” is no longer in Home Assistant.` };
  if (state === "unknown") return { ok: false, wrote: false, state, message: `Taxis couldn't read “${name}”, so it was left as it is.` };
  // One Home Assistant can't load doesn't run, and can't be switched off.
  if (state === "unavailable" && !on) return { ok: true, wrote: false, state, message: `“${name}” can't run (it is unavailable), so it was left as it is.` };

  let sendError: string | null = null;
  let unanswered = false;
  try {
    await io.ha.act({ domain: "automation", service: `turn_${want}`, entityIds: [entityId], ...(on ? {} : { data: { stop_actions: true } }) });
  } catch (e) {
    sendError = why(e); // It may have happened all the same: the state says.
    // `sent`: the connection closed with the call on its way (socket.ts).
    unanswered = e instanceof SlowService || (e as { sent?: unknown }).sent === true;
  }
  state = await readState();
  for (let attempt = 1; attempt < ATTEMPTS && state !== want; attempt++) {
    await sleep(500);
    state = await readState();
  }
  if (state === want) return { ok: true, wrote: true, state, message: `Switched ${want}.` };
  const message = sendError === null ? `“${name}” did not switch ${want} in time.` : `Taxis couldn't switch “${name}” ${want} (${sendError}).`;
  return { ok: false, wrote: true, state, message, ...(unanswered ? { late: true } : {}) };
}
