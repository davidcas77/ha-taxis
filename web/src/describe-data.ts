// What the "Describe" page works out and does, with no React in it
// (docs/design/automation-drafts.md, "What the user sees").

import {
  DRAFT_DESCRIPTION_MAX,
  DRAFT_ROOMS_MAX,
  type DraftContextRequest,
  type DraftContextResponse,
  type DraftRequest,
  type DraftResponse,
  type DraftWarnings,
  type InstalledDraftItem,
} from "../../shared/automation-draft-api.ts";
import type { ControlRequest, ControlResponse } from "../../shared/control.ts";
import type { Change, ChangeInput } from "../../shared/types.ts";
import { cell } from "./control/store.ts";

export type Preview = Extract<DraftContextResponse, { ok: true }>;
export type Answer = Extract<DraftResponse, { ok: true }>;
export type Composer = {
  description: string;
  areaIds: string[];
  // What would be sent for exactly this text and these rooms; null until read.
  preview: Preview | null;
  loading: boolean;
  making: boolean;
  answer: Answer | null;
  error: string | null;
  // Counts refusals to make a draft, so that the page can show the preview again.
  lookAgain: number;
};

export const askable = (s: Pick<Composer, "description" | "areaIds">) =>
  Boolean(s.description.trim()) && s.description.trim().length <= DRAFT_DESCRIPTION_MAX && s.areaIds.length >= 1 && s.areaIds.length <= DRAFT_ROOMS_MAX;

export const canMake = (s: Composer) => !s.making && !!s.preview && s.preview.aiReady && s.preview.sent > 0;

export function createComposer(deps: {
  context: (request: DraftContextRequest) => Promise<DraftContextResponse>;
  make: (request: DraftRequest) => Promise<DraftResponse>;
}) {
  const state = cell<Composer>({
    description: "",
    areaIds: [],
    preview: null,
    loading: false,
    making: false,
    answer: null,
    error: null,
    lookAgain: 0,
  });
  const set = (patch: Partial<Composer>) => state.set({ ...state.get(), ...patch });
  // A newer edit or read makes an answer that is still on its way stale.
  let turn = 0;
  const request = (): DraftContextRequest => ({ description: state.get().description, areaIds: state.get().areaIds });

  // Free: nothing goes to the provider.
  async function load(keepError = false) {
    if (!askable(state.get())) return;
    const mine = ++turn;
    set({ loading: true, ...(keepError ? {} : { error: null }) });
    const response = await deps.context(request());
    if (mine !== turn) return;
    if (response.ok) set({ preview: response, loading: false });
    else set({ preview: null, loading: false, error: response.error });
  }

  return {
    get: state.get,
    subscribe: state.subscribe,
    load: () => load(),
    edit(patch: Partial<Pick<Composer, "description" | "areaIds">>) {
      turn++;
      set({ ...patch, preview: null, loading: false, error: null });
    },
    /** The one paid call: only for a preview of what is typed now, and never again on its own. */
    async make() {
      const now = state.get();
      if (!canMake(now)) return;
      set({ making: true, answer: null, error: null });
      const response = await deps.make({ ...request(), fingerprint: now.preview!.fingerprint });
      if (response.ok) return set({ making: false, answer: response });
      // What would be sent may have changed (409): show it again, and leave the press to the user.
      set({ making: false, preview: null, error: response.error, lookAgain: state.get().lookAgain + 1 });
      await load(true);
    },
    discard: () => set({ answer: null }),
  };
}

/** What an answer without a draft says. */
export function answerText(answer: Exclude<Answer, { status: "drafted" }>): string {
  switch (answer.status) {
    case "setup":
      return "Set up an AI provider and a Strong model in Settings first. Nothing was sent.";
    case "unpriced":
      return "The Strong model has no known price, so the monthly limit can't be checked. Enter its price under Settings, AI. Nothing was sent.";
    case "cap":
      return "This call would pass your monthly AI limit, so no draft was made.";
    case "limited":
      return "A draft was asked for a moment ago. Wait a few seconds, then press again. Nothing was sent.";
    case "unavailable":
      return answer.reason;
    case "refused":
      // The model's own words are shown as its words, never as Taxis's.
      return answer.by === "model" ? `The AI said: ${answer.reason}` : `Taxis refused the draft. ${answer.reason}`;
  }
}

const list = (names: readonly string[]) => names.join(", ");
export const startsLine = (starts: readonly string[]) => `This will also start: ${list(starts)}.`;
export const alsoLine = (names: readonly string[]) => `These also control the same things: ${list(names)}.`;
export const STARTS_UNKNOWN = "What else it starts could not be checked.";

export function warningLines(w: DraftWarnings): string[] {
  return [
    ...(w.alsoControlled.length ? [alsoLine(w.alsoControlled)] : []),
    ...(w.starts.length ? [startsLine(w.starts)] : []),
    ...(w.loopWhenOn.length ? [`If ${list(w.loopWhenOn)} is switched on, this and it would keep starting each other.`] : []),
    ...(w.unreadable
      ? [`${w.unreadable} automation${w.unreadable === 1 ? "" : "s"} couldn't be read, so Taxis can't tell what ${w.unreadable === 1 ? "it does" : "they do"}.`]
      : []),
    ...(w.unavailable.length ? [`Unavailable now: ${list(w.unavailable.map((e) => `${e.name} (${e.entityId})`))}.`] : []),
    ...(w.numericRecovery ? ["A trigger on a number can also fire when the sensor comes back after being unavailable."] : []),
  ];
}

type Untouched = Extract<InstalledDraftItem, { kind: "untouched" }>;

/** The change that switches an installed draft, for Changes. */
export function switchInput(item: Untouched, enabled: boolean): ChangeInput {
  const draft = { ...item.draft, enabled, expected: item.expected };
  return { kind: "automation", op: "update", fields: { automation_id: item.id, alias: draft.alias, draft } };
}

export const waitingOn = (changes: readonly Change[], id: string) =>
  changes.find((c) => c.kind === "automation" && c.targetId === id && (c.after.draft as { enabled?: unknown } | undefined)?.enabled === true);

export const offersOn = (item: InstalledDraftItem, state: string): item is Untouched => item.kind === "untouched" && !(state === "on" && item.draft.enabled);

export const offersOff = (item: InstalledDraftItem, state: string, changes: readonly Change[]) =>
  item.kind !== "untouched" || state !== "off" || item.draft.enabled || !!waitingOn(changes, item.id);

/**
 * Off at once, then off for good: the press first, whatever else is true, and
 * only then the change. Returns what the press answered when it wasn't plain yes.
 */
export async function turnOff(
  item: InstalledDraftItem,
  changes: readonly Change[],
  deps: {
    control: (request: ControlRequest) => Promise<ControlResponse>;
    propose: (input: ChangeInput) => Promise<unknown>;
    removeChange: (id: number) => Promise<unknown>;
    // The list as it is now; null when it couldn't be read.
    read?: () => Promise<InstalledDraftItem[] | null>;
  },
): Promise<string | null> {
  const answer = await deps.control({ intent: "off", entityIds: [item.entityId] });
  const waiting = waitingOn(changes, item.id);
  // The page may be behind: the lasting change follows what is saved now.
  const fresh = await deps.read?.();
  const now = fresh ? fresh.find((d) => d.id === item.id) : item;
  if (now?.kind === "untouched" && now.draft.enabled) await deps.propose(switchInput(now, false));
  // Saved as off already: only a Turn on still waiting would bring it back.
  else if (waiting) await deps.removeChange(waiting.id);
  return answer.ok ? null : answer.error;
}

/** "Off now", said only when the live state says so, never from the press. */
export function offLine(item: InstalledDraftItem, live: string | undefined, pressed: boolean, sent = false): string | null {
  if (live !== "off") return sent ? "Sent. Waiting for Home Assistant to confirm." : null;
  const again = "Off now. A restart switches it on again.";
  if (item.kind === "untouched") return item.draft.enabled ? again : pressed ? "Off now." : null;
  return pressed ? `${again} To keep it off, switch it off or delete it in Home Assistant.` : null;
}

// An Apply may have installed or switched a draft since the server last read the
// house, so the list is asked for afresh until one fresh answer arrives: not on
// every load.
let applied = false;
export const draftsApplied = () => {
  applied = true;
};
export const needsFresh = () => applied;
export const gotFresh = () => {
  applied = false;
};
