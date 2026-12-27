import type { HandoverEntry, HandoverRecord, HandoverStep } from "../../shared/handover.ts";
import { switchAutomation, type Switched, type SwitchIO } from "./switch-automation.ts";

// Going live and handing back (docs/design/go-live.md). The user's automations go
// off before the Taxis one goes on, and the other way round back, so a room never
// has two at once. The record is saved before the first write.

export type HandoverIO = SwitchIO & {
  records: { all(): HandoverRecord[]; save(records: HandoverRecord[]): void };
};

export type HandoverResult = { ok: boolean; error?: string; done?: true; steps: HandoverStep[] };

const SLOW = "Home Assistant was slow, so this may still change. Check it in a minute, and use Hand back if something is wrong.";

const put = (io: HandoverIO, record: HandoverRecord) => io.records.save([...io.records.all().filter((r) => r.automationId !== record.automationId), record]);
const drop = (io: HandoverIO, automationId: string) => io.records.save(io.records.all().filter((r) => r.automationId !== automationId));

const step = (entry: HandoverEntry, to: "on" | "off", result: Pick<Switched, "ok" | "message">): HandoverStep => ({
  id: entry.id,
  name: entry.name,
  to,
  ok: result.ok,
  message: result.message,
});

export type GoLivePlan = {
  taxis: HandoverEntry;
  // The user's automations to switch off: the ones that are on.
  switchOff: HandoverEntry[];
  // Already off because another live hand-over has them switched off.
  held: HandoverEntry[];
  at: string;
};

export async function goLive(io: HandoverIO, plan: GoLivePlan): Promise<HandoverResult> {
  const { taxis, switchOff, held, at } = plan;
  const record: HandoverRecord = { automationId: taxis.id, name: taxis.name, state: "switching", at, stoodDown: [...switchOff, ...held] };
  put(io, record);

  const steps: HandoverStep[] = [];
  // What this run touched, in order, to switch back if something fails.
  const touched: { entry: HandoverEntry; was: boolean }[] = [];
  let failed: string | null = null;
  // A call with no answer may still happen: then the record is never dropped.
  let late = false;
  for (const [entry, on] of [...switchOff.map((e) => [e, false] as const), [taxis, true] as const]) {
    const result = await switchAutomation(io, entry.id, entry.name, on);
    steps.push(step(entry, on ? "on" : "off", result));
    if (result.wrote) touched.push({ entry, was: !on });
    if (!result.ok) {
      failed = result.message;
      late = result.late === true;
      // Taxis may still come on, so the others stay off.
      if (late && entry.id === taxis.id) return { ok: false, error: `Your automations were left off. ${SLOW}`, steps };
      break;
    }
  }
  if (failed === null) {
    put(io, { ...record, state: "live" });
    return { ok: true, steps };
  }

  const stillSwitched = new Set<string>();
  for (const { entry, was } of touched.reverse()) {
    const back = await switchAutomation(io, entry.id, entry.name, was);
    late ||= back.late === true;
    // As in handBack: while Taxis may still be on, the others stay off, so the two never run together.
    if (entry.id === taxis.id && (back.state === "on" || back.state === "unknown")) {
      steps.push(step(entry, "off", back));
      return {
        ok: false,
        error: `Going live didn't work, and the Taxis automation could not be switched off again, so your automations were left off. ${late ? SLOW : `Use Hand back. ${back.message}`}`,
        steps,
      };
    }
    // One that never changed needs no second line.
    if (back.wrote || !back.ok)
      steps.push(step(entry, was ? "on" : "off", { ok: back.ok, message: back.ok ? `Switched ${was ? "on" : "off"} again.` : back.message }));
    if (!back.ok) stillSwitched.add(entry.id);
  }
  // The record stays as it was saved: switching, with all of them.
  if (late) return { ok: false, error: `Going live didn't work. ${SLOW}`, steps };
  if (stillSwitched.size === 0) {
    drop(io, taxis.id);
    return { ok: false, error: `Going live didn't work, and everything was switched back. ${failed}`, steps };
  }
  put(io, { ...record, stoodDown: [...switchOff.filter((e) => stillSwitched.has(e.id)), ...held] });
  return { ok: false, error: `Going live didn't work, and not everything could be switched back. Check the list, then use Hand back. ${failed}`, steps };
}

// `record` is null when the Taxis automation was switched on by hand: it is only switched off.
export async function handBack(io: HandoverIO, taxis: HandoverEntry, record: HandoverRecord | null): Promise<HandoverResult> {
  if (record) put(io, { ...record, state: "switching" });

  const own = await switchAutomation(io, taxis.id, taxis.name, false);
  const steps = [step(taxis, "off", own.state === "gone" ? { ok: true, message: own.message } : own)];
  if (own.state === "on" || own.state === "unknown") {
    return { ok: false, error: `The Taxis automation could not be switched off, so your automations were left off. ${own.late ? SLOW : own.message}`, steps };
  }

  const remaining: HandoverEntry[] = [];
  let late = false;
  // Not there to switch on: disabled, renamed or removed. Nothing more can be done for it.
  let missing: string | null = null;
  const others = io.records.all().filter((r) => r.automationId !== taxis.id);
  for (const entry of record?.stoodDown ?? []) {
    const holder = others.find((r) => r.stoodDown.some((e) => e.id === entry.id));
    if (holder) {
      steps.push(step(entry, "off", { ok: true, message: `Left off: “${holder.name}” is live and still has it switched off.` }));
      continue;
    }
    const result = await switchAutomation(io, entry.id, entry.name, true);
    late ||= result.late === true;
    if (result.state === "gone") {
      missing = `“${entry.name}” isn't in Home Assistant under that name any more. If you renamed or disabled it, switch it on yourself.`;
      steps.push(step(entry, "on", { ok: false, message: missing }));
      continue;
    }
    steps.push(step(entry, "on", result));
    if (!result.ok) remaining.push(entry);
  }

  if (record) {
    // What is left keeps the record, shown as interrupted, so it can be tried again.
    if (remaining.length > 0 || (!own.ok && own.state !== "gone")) put(io, { ...record, state: "switching", stoodDown: remaining });
    else drop(io, taxis.id);
  }
  const bad = steps.find((s) => !s.ok && s.message !== missing);
  if (bad) return { ok: false, error: `Handing back didn't finish. ${late ? SLOW : bad.message}`, steps };
  return missing ? { ok: false, done: true, error: `Handed back, but check this. ${missing}`, steps } : { ok: true, steps };
}
