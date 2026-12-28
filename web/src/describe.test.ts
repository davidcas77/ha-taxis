// The "Describe" page: what it sends and when, what it says, and what Changes and
// the panel show of a draft. Invented data.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { DraftResponse, DraftWarnings, InstalledDraftItem, PendingDraft } from "../../shared/automation-draft-api.ts";
import type { AutomationDraft } from "../../shared/automation-drafts.ts";
import { validateInput } from "../../shared/changes.ts";
import type { Change } from "../../shared/types.ts";
import { ChangeDetails } from "./change-description.tsx";
import { ControlRow } from "./control/row.tsx";
import { answerText, createComposer, offersOff, offersOn, offLine, STARTS_UNKNOWN, switchInput, turnOff, warningLines } from "./describe-data.ts";
import { DraftItem } from "./describe.tsx";
import { readDraftChecks } from "./draft-checks.ts";

vi.mock("./control/hooks.ts", () => ({
  usePanel: () => ({
    act: vi.fn(),
    h: { entities: { "automation.renamed": { automationId: "taxis_draft_0123456789abcdef" }, "automation.mine": { automationId: "mine" } } },
  }),
  useStates: () => () => ({ s: "off", a: {} }),
  useStatus: () => ({ loaded: true, state: "live" }),
  useNow: () => 0,
  useLiveStream: () => {},
  favourites: { subscribe: () => () => {}, get: () => [] },
}));
vi.mock("./control/star.tsx", () => ({ Star: () => null }));

const ID = "taxis_draft_0123456789abcdef";
const draft: AutomationDraft = {
  version: 1,
  alias: "Study window",
  enabled: false,
  triggers: [{ type: "state", entityId: "binary_sensor.window", to: "on" }],
  conditions: [],
  actions: [{ type: "service", service: "light.turn_on", entityId: "light.lamp", data: {} }],
  expected: null,
};
const words = { when: ["the window opens"], onlyIf: [], then: ["open the blind, which you set as a blind"] };
const item = (over: Partial<AutomationDraft> = {}, state: "on" | "off" = "off"): Extract<InstalledDraftItem, { kind: "untouched" }> => ({
  id: ID,
  entityId: "automation.renamed",
  name: "Study window",
  state,
  kind: "untouched",
  draft: { ...draft, ...over },
  words,
  expected: "a".repeat(64),
  starts: [],
});
const other = (kind: "edited" | "unreadable"): InstalledDraftItem => ({ id: ID, entityId: "automation.renamed", name: "Study window", state: "on", kind });
const change = (d: AutomationDraft, id = 1): Change => ({
  id,
  kind: "automation",
  op: d.expected === null ? "create" : "update",
  targetId: ID,
  scope: null,
  before: {},
  after: { automation_id: ID, alias: d.alias, draft: d },
  createdAt: "",
});

const preview = (fingerprint = "f1", over: Record<string, unknown> = {}) => ({
  ok: true as const,
  system: "s",
  content: "c",
  sent: 2,
  leftOut: 0,
  fingerprint,
  aiReady: true,
  ...over,
});
function composer(answer: DraftResponse = { ok: true, status: "limited" }) {
  const context = vi.fn(async () => preview());
  const make = vi.fn(async () => answer);
  const c = createComposer({ context, make });
  c.edit({ description: "Lamp on", areaIds: ["study"] });
  return { c, context, make };
}

describe("asking for a draft", () => {
  it("makes the paid call only on the press, and only for a preview of what is typed", async () => {
    const { c, make } = composer();
    await c.make();
    await c.load();
    expect(make).not.toHaveBeenCalled();
    await c.make();
    expect(make).toHaveBeenCalledExactlyOnceWith({ description: "Lamp on", areaIds: ["study"], fingerprint: "f1" });
    c.edit({ description: "Lamp off" });
    expect(c.get().preview).toBeNull();
    await c.make();
    expect(make).toHaveBeenCalledOnce();
  });

  it("drops a preview that answers after an edit", async () => {
    let release!: () => void;
    const c = createComposer({ context: () => new Promise((resolve) => (release = () => resolve(preview()))), make: vi.fn() });
    c.edit({ description: "Lamp on", areaIds: ["study"] });
    const reading = c.load();
    c.edit({ areaIds: ["kitchen"] });
    release();
    await reading;
    expect(c.get().preview).toBeNull();
  });

  it("asks nothing for no text, no room or four rooms, and offers no call without a provider", async () => {
    const { c, context, make } = composer();
    for (const patch of [{ description: " " }, { description: "x", areaIds: [] }, { areaIds: ["a", "b", "c", "d"] }]) {
      c.edit(patch);
      await c.load();
    }
    expect(context).not.toHaveBeenCalled();
    context.mockResolvedValue(preview("f1", { aiReady: false }));
    c.edit({ areaIds: ["a"] });
    await c.load();
    await c.make();
    expect(make).not.toHaveBeenCalled();
  });

  it("reads the preview again after a refusal such as 409, and does not send again", async () => {
    const { c, context, make } = composer({ ok: false, error: "What would be sent has changed." });
    await c.load();
    context.mockResolvedValue(preview("f2"));
    await c.make();
    expect(make).toHaveBeenCalledOnce();
    expect(c.get()).toMatchObject({ error: "What would be sent has changed.", lookAgain: 1, preview: { fingerprint: "f2" } });
  });

  it("has a sentence for every status, and marks the model's words as its own", () => {
    const answers = [
      { status: "setup" },
      { status: "unpriced" },
      { status: "cap" },
      { status: "limited" },
      { status: "unavailable", reason: "Try later." },
      { status: "refused", by: "taxis", reason: "No locks." },
      { status: "refused", by: "model", reason: "<b>I can't</b>" },
    ] as const;
    const texts = answers.map((a) => answerText({ ok: true, ...a }));
    expect(new Set(texts).size).toBe(answers.length);
    expect(texts.at(-2)).toBe("Taxis refused the draft. No locks.");
    expect(texts.at(-1)).toBe("The AI said: <b>I can't</b>");
  });

  it("shows only the warnings that apply", () => {
    const none: DraftWarnings = { alsoControlled: [], starts: [], loopWhenOn: [], unreadable: 0, unavailable: [], numericRecovery: false };
    expect(warningLines(none)).toEqual([]);
    expect(warningLines({ ...none, starts: ["Porch"] })).toEqual(["This will also start: Porch."]);
    expect(
      warningLines({
        alsoControlled: ["A"],
        starts: ["B"],
        loopWhenOn: ["C"],
        unreadable: 1,
        unavailable: [{ entityId: "light.lamp", name: "Lamp" }],
        numericRecovery: true,
      }),
    ).toHaveLength(6);
  });
});

describe("switching an installed draft", () => {
  it("turns on through Changes, with what was read as `expected`", () => {
    const input = switchInput(item(), true);
    expect(input).toEqual({
      kind: "automation",
      op: "update",
      fields: { automation_id: ID, alias: draft.alias, draft: { ...draft, enabled: true, expected: "a".repeat(64) } },
    });
    expect(validateInput(input)).toBeNull();
  });

  const deps = () => {
    const order: string[] = [];
    return {
      order,
      control: vi.fn(async () => (order.push("control"), { ok: true as const })),
      propose: vi.fn(async () => void order.push("propose")),
      removeChange: vi.fn(async () => void order.push("remove")),
    };
  };

  it("presses off first, and adds the change only when the stored draft is on", async () => {
    const d = deps();
    expect(await turnOff(item({ enabled: true }), [], d)).toBeNull();
    expect(d.control).toHaveBeenCalledWith({ intent: "off", entityIds: ["automation.renamed"] });
    expect(d.propose).toHaveBeenCalledWith(switchInput(item({ enabled: true }), false));
    expect(d.order).toEqual(["control", "propose"]);

    for (const quiet of [item(), other("edited"), other("unreadable")]) {
      const e = deps();
      await turnOff(quiet, [], e);
      expect(e.order).toEqual(["control"]);
    }
  });

  it("drops a waiting Turn on when the draft is saved as off", async () => {
    const d = deps();
    await turnOff(item(), [change({ ...draft, enabled: true, expected: "a".repeat(64) }, 9)], d);
    expect(d.removeChange).toHaveBeenCalledExactlyOnceWith(9);
    expect(d.propose).not.toHaveBeenCalled();
  });

  it("returns what a slow press answered, and still adds the change", async () => {
    const d = deps();
    d.control.mockResolvedValue({ ok: false, error: "Study window is taking long. It may still happen." } as never);
    expect(await turnOff(item({ enabled: true }), [], d)).toContain("may still happen");
    expect(d.propose).toHaveBeenCalledOnce();
  });

  it("says Off now only from the live state", () => {
    const on = item({ enabled: true });
    expect(offLine(on, undefined, true)).toBeNull();
    expect(offLine(on, "on", true)).toBeNull();
    expect(offLine(on, "off", true)).toBe("Off now. A restart switches it on again.");
    expect(offLine(item(), "off", true)).toBe("Off now.");
    expect(offLine(item(), "off", false)).toBeNull();
    expect(offLine(other("edited"), "off", true)).toContain("delete it in Home Assistant");
    expect(offLine(other("edited"), "on", true)).toBeNull();
  });

  it("offers Turn off, never Turn on, for an edited or unreadable one", () => {
    for (const kind of ["edited", "unreadable"] as const) {
      expect(offersOn(other(kind), "off")).toBe(false);
      expect(offersOff(other(kind), "off", [])).toBe(true);
    }
    expect(offersOn(item(), "off")).toBe(true);
    expect(offersOn(item({ enabled: true }, "on"), "on")).toBe(false);
    expect(offersOff(item(), "off", [])).toBe(false);
    expect(offersOff(item(), "on", [])).toBe(true);
  });

  const card = (value: InstalledDraftItem) =>
    renderToStaticMarkup(createElement(DraftItem, { item: value, live: undefined, pressed: false, note: null, waiting: false, open: () => {} }));

  it("says what else it starts couldn't be checked, not that there is nothing", () => {
    expect(card({ ...item(), starts: null })).toContain(STARTS_UNKNOWN);
    expect(card(item())).not.toContain(STARTS_UNKNOWN);
    expect(card({ ...item(), starts: ["Porch"] })).toContain("This will also start: Porch.");
    expect(card(other("edited"))).toContain("Edited in Home Assistant");
    expect(card(other("unreadable"))).toContain("couldn&#x27;t read its settings");
  });
});

describe("a draft in Changes", () => {
  const html = (d: AutomationDraft, draftCheck?: PendingDraft | null) => renderToStaticMarkup(createElement(ChangeDetails, { change: change(d), draftCheck }));
  const pending: PendingDraft = { changeId: 1, automationId: ID, words, starts: ["Porch"], alsoControlled: ["Hall"] };
  const on = { ...draft, enabled: true, expected: "a".repeat(64) };

  it("shows the server's words and warnings, for a new one and a Turn on", () => {
    for (const d of [draft, on]) {
      const out = html(d, pending);
      expect(out).toContain("which you set as a blind");
      expect(out).toContain("This will also start: Porch.");
      expect(out).toContain("These also control the same things: Hall.");
      expect(out).not.toContain(STARTS_UNKNOWN);
    }
  });

  it("shows the local words and says so when that couldn't be asked", () => {
    for (const check of [null, { ...pending, starts: null, alsoControlled: null }]) expect(html(on, check)).toContain(STARTS_UNKNOWN);
    expect(html(on, null)).toContain("light.lamp");
    // History: the local words, and nothing about checking.
    expect(html(on)).toContain("light.lamp");
    expect(html(on)).not.toContain(STARTS_UNKNOWN);
  });

  it("gives a Turn off its words, with nothing about starting", () => {
    const out = html({ ...draft, expected: "a".repeat(64) }, null);
    expect(out).toContain("light.lamp");
    expect(out).not.toContain(STARTS_UNKNOWN);
  });

  it("asks the server only when a draft is in the list", async () => {
    const read = vi.fn(async () => ({ ok: true as const, drafts: [], pending: [pending] }));
    expect(await readDraftChecks([{ ...change(draft), after: { recipe: "motion_lights" } }], read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect((await readDraftChecks([change(draft)], read))?.get(1)).toEqual(pending);
  });
});

describe("the control panel row", () => {
  const row = (entityId: string) =>
    renderToStaticMarkup(createElement(ControlRow, { control: { entityId, name: "A", domain: "automation", deviceClass: null } as never }));

  it("offers a draft Off only, whatever its entity id", () => {
    expect(row("automation.renamed")).toContain("Switch off A");
    expect(row("automation.renamed")).not.toContain('role="switch"');
    expect(row("automation.mine")).toContain('role="switch"');
  });
});

describe("Turn off when the page is behind", () => {
  const run = async (page: InstalledDraftItem, now: InstalledDraftItem[] | null, changes: Change[] = []) => {
    const order: string[] = [];
    const propose = vi.fn(async (_input: unknown) => void order.push("propose"));
    const removeChange = vi.fn(async () => void order.push("remove"));
    await turnOff(page, changes, {
      control: async () => (order.push("control"), { ok: true }),
      read: async () => (order.push("read"), now),
      propose,
      removeChange,
    });
    return { order, propose };
  };

  it("presses first, then decides from a fresh list", async () => {
    const saved = { ...item({ enabled: true }), expected: "b".repeat(64) };
    const on = await run(item(), [saved]);
    expect(on.order).toEqual(["control", "read", "propose"]);
    expect(on.propose).toHaveBeenCalledWith(switchInput(saved, false));
    const waiting = change({ ...draft, enabled: true, expected: "a".repeat(64) });
    expect((await run(item({ enabled: true }), [item()], [waiting])).order).toEqual(["control", "read", "remove"]);
    // The read failed: what the page has.
    expect((await run(item({ enabled: true }), null)).order).toEqual(["control", "read", "propose"]);
  });

  it("says it is waiting after an ok press, and Off now only from the live state", () => {
    const waiting = "Sent. Waiting for Home Assistant to confirm.";
    expect(offLine(item({ enabled: true }), "on", true, true)).toBe(waiting);
    expect(offLine(item({ enabled: true }), undefined, true, true)).toBe(waiting);
    expect(offLine(item({ enabled: true }), "off", true, true)).toContain("Off now.");
  });
});

it("says a cover's kind wasn't checked when the server couldn't be asked, and not in history", () => {
  const cover = change({ ...draft, actions: [{ type: "service", service: "cover.open_cover", entityId: "cover.blind", data: {} }] });
  const html = (draftCheck?: PendingDraft | null) => renderToStaticMarkup(createElement(ChangeDetails, { change: cover, draftCheck }));
  const line = "The kind of this cover could not be checked here.";
  expect(html(null)).toContain(line);
  expect(html()).not.toContain(line);
  expect(html({ changeId: 1, automationId: ID, words, starts: [], alsoControlled: [] })).not.toContain(line);
});
