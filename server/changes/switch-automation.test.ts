import { describe, expect, it, vi } from "vitest";

import { SlowService, type ControlAction } from "../ha/socket.ts";
import type { RawRegistry } from "../model/hierarchy.ts";
import { switchAutomation, type SwitchIO } from "./switch-automation.ts";

function fake(state: string, takes = true) {
  const t = { state, sleeps: 0, act: vi.fn<(a: ControlAction) => Promise<void>>(), io: {} as SwitchIO };
  t.act.mockImplementation(async (a) => {
    if (takes) t.state = a.service === "turn_on" ? "on" : "off";
  });
  t.io = {
    ha: { act: t.act },
    sleep: async () => void t.sleeps++,
    readFresh: async () => ({ states: [{ entity_id: "automation.a", state: t.state, attributes: { id: "17" } }] }) as unknown as RawRegistry,
  };
  return t;
}

describe("switchAutomation", () => {
  it("calls the service for the entity, stopping its actions when switching off", async () => {
    const t = fake("on");
    expect(await switchAutomation(t.io, "17", "A", false)).toMatchObject({ ok: true, wrote: true, state: "off" });
    expect(await switchAutomation(t.io, "automation.a", "A", true)).toMatchObject({ ok: true, state: "on" });
    expect(t.act.mock.calls).toEqual([
      [{ domain: "automation", service: "turn_off", entityIds: ["automation.a"], data: { stop_actions: true } }],
      [{ domain: "automation", service: "turn_on", entityIds: ["automation.a"] }],
    ]);
  });

  it("sends nothing when it is already so, or gone", async () => {
    const t = fake("off");
    expect(await switchAutomation(t.io, "17", "A", false)).toMatchObject({ ok: true, wrote: false });
    expect(await switchAutomation(t.io, "other", "B", false)).toMatchObject({ ok: false, state: "gone" });
    expect(t.act).not.toHaveBeenCalled();
  });

  it("waits about five seconds, then fails", async () => {
    const t = fake("on", false);
    expect(await switchAutomation(t.io, "17", "A", false)).toMatchObject({ ok: false, wrote: true, state: "on" });
    expect(t.sleeps).toBe(9);
  });

  it("marks a call that may still happen", async () => {
    const t = fake("on", false);
    for (const error of [new SlowService("automation.turn_off"), Object.assign(new Error("closed"), { sent: true })]) {
      t.act.mockRejectedValueOnce(error);
      expect(await switchAutomation(t.io, "17", "A", false)).toMatchObject({ ok: false, late: true });
    }
    t.act.mockRejectedValueOnce(new Error("refused"));
    expect((await switchAutomation(t.io, "17", "A", false)).late).toBeUndefined();
  });

  it("goes by the state when the call itself fails", async () => {
    const t = fake("on");
    t.act.mockImplementationOnce(async () => {
      t.state = "off";
      throw new Error("no answer within 20s");
    });
    expect((await switchAutomation(t.io, "17", "A", false)).ok).toBe(true);
    t.act.mockRejectedValue(new Error("refused"));
    expect(await switchAutomation(t.io, "17", "A", true)).toMatchObject({ ok: false, message: expect.stringContaining("refused") });
  });
});

describe("switchAutomation and a draft", () => {
  const id = "taxis_draft_0123456789abcdef";

  it("reads and calls nothing to switch one on", async () => {
    const t = fake("off");
    const readFresh = vi.fn(t.io.readFresh);
    expect(await switchAutomation({ ...t.io, readFresh }, id, "A", true)).toMatchObject({
      ok: false,
      wrote: false,
      message: expect.stringContaining("Describe"),
    });
    expect(readFresh).not.toHaveBeenCalled();
    expect(t.act).not.toHaveBeenCalled();
  });

  it("switches one off", async () => {
    const t = fake("on");
    const readFresh = async () => ({ states: [{ entity_id: "automation.a", state: t.state, attributes: { id } }] }) as unknown as RawRegistry;
    expect(await switchAutomation({ ...t.io, readFresh }, id, "A", false)).toMatchObject({ ok: true, state: "off" });
  });
});
