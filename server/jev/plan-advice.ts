import { createHmac, randomBytes } from "node:crypto";
import { PLAN_ADVICE_COUNT_MAX, type PlanAdviceCheck, type PlanAdviceRequest, type PlanAdviceResult } from "../../shared/plan-advice.ts";
import type { settingsStore } from "../settings.ts";
import { JevError, type jevService } from "./service.ts";

const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 32;
type Decision = Pick<Extract<PlanAdviceResult, { ok: true }>, "outcome" | "check">;
type Saved = Decision & { checkedAt: string; savedAt: number };

const outcomes = {
  occupancy: "Start by reviewing room occupancy evidence.",
  motion_lights: "Start by preparing motion lighting.",
  left_open: "Start by reviewing a contact-based left-open reminder.",
  defer: "Defer choosing a starting automation until the check is done.",
} satisfies Record<Decision["outcome"], string>;

const checks = {
  "stationary-coverage": "Check whether presence evidence covers someone sitting still.",
  "verify-opening": "Check that the intended door or window has a reporting contact.",
  "compare-zones": "Check which physical zones the linked inputs and channels actually cover.",
  "check-existing-rules": "Check current rules for shared targets or overlapping behavior.",
  "check-reporting": "Check that the needed inputs and outputs are still reporting.",
} satisfies Record<PlanAdviceCheck, string>;

function choices(input: PlanAdviceRequest) {
  const evidence = input.evidence;
  const options = new Map<string, Decision>();
  const add = (outcome: Decision["outcome"], check: PlanAdviceCheck) => options.set(`${outcome}_${check}`, { outcome, check });
  for (const outcome of input.outcomes) {
    if (outcome === "occupancy") add(outcome, "stationary-coverage");
    if (outcome === "motion_lights") add(outcome, "compare-zones");
    if (outcome === "left_open") add(outcome, "verify-opening");
  }
  add("defer", "check-reporting");
  if (input.outcomes.includes("occupancy")) add("defer", "stationary-coverage");
  if (input.outcomes.includes("left_open")) add("defer", "verify-opening");
  if (input.outcomes.includes("motion_lights") || evidence.sharedChannels || evidence.ambiguousChannels || evidence.openPassages) add("defer", "compare-zones");
  if (evidence.existingRules !== "none-reported") add("defer", "check-existing-rules");
  return options;
}

export function jevPlanAdvice(deps: {
  settings: ReturnType<typeof settingsStore>;
  check: ReturnType<typeof jevService>["check"];
  authorizationGeneration: () => number;
  clock?: () => number;
}) {
  const clock = deps.clock ?? Date.now;
  const salt = randomBytes(32);
  const completed = new Map<string, Saved>();
  const authorization = () => {
    const settings = deps.settings.jev();
    const key = deps.settings.jevKey();
    const digest = createHmac("sha256", salt)
      .update(JSON.stringify([settings.enabled, settings.model, settings.monthlyRequestLimit, key, deps.authorizationGeneration()]))
      .digest("hex");
    return { enabled: settings.enabled, model: settings.model, keySet: Boolean(key), digest };
  };
  let retainedAuthorization: string | undefined;

  async function ask(input: PlanAdviceRequest): Promise<Extract<PlanAdviceResult, { ok: true }>> {
    const { enabled, model, keySet, digest } = authorization();
    if (retainedAuthorization !== digest) {
      completed.clear();
      retainedAuthorization = digest;
    }
    if (!enabled) throw new JevError("Enable Jev decisions in Settings first.", 409, "setup");
    if (!keySet) throw new JevError("Add a Jev API key in Settings first.", 409, "setup");

    const cacheKey = createHmac("sha256", salt)
      .update(JSON.stringify([model, input]))
      .digest("hex");
    const now = clock();
    for (const [key, value] of completed) if (now < value.savedAt || now - value.savedAt >= TTL_MS) completed.delete(key);
    const cached = completed.get(cacheKey);
    if (cached) return result(cached, true);

    const options = choices(input);
    const review = await deps.check({
      model,
      state: input,
      questions: {
        start: {
          type: "choice",
          instructions: [
            "Choose a sensible starting point for planning and the next check, or defer if the evidence is weak or overlapping.",
            `The locally offered outcomes and anonymous categories are planning evidence only. Counts are capped at ${PLAN_ADVICE_COUNT_MAX}.`,
            "Placements can share a channel. Area-only inputs do not establish placement. An open passage does not establish a reporting door or window.",
            "Checked means locally assessed, not tested physical coverage. No rules reported does not establish their absence. Never infer that an automation is ready to install.",
          ].join(" "),
          criteria: Object.fromEntries([...options].map(([key, { outcome, check }]) => [key, `${outcomes[outcome]} ${checks[check]}`])),
        },
      },
    });
    if (authorization().digest !== digest) throw new JevError("Jev settings changed during the check. Ask again with the current settings.", 409, "stale");
    const decision = options.get(review.answers.start?.choice);
    if (!decision) throw new JevError("Jev returned an unreadable decision.");

    const savedAt = clock();
    const saved = { ...decision, savedAt, checkedAt: new Date(savedAt).toISOString() };
    const oldest = completed.keys().next().value;
    if (completed.size >= MAX_ENTRIES && oldest !== undefined) completed.delete(oldest);
    completed.set(cacheKey, saved);
    return result(saved, false);
  }
  return { ask };
}

function result({ outcome, check, checkedAt }: Saved, cached: boolean): Extract<PlanAdviceResult, { ok: true }> {
  return { ok: true, outcome, check, checkedAt, cached };
}
