import type { JevCheckChoice } from "../../shared/jev-checks.ts";
import type { JevModel } from "../../shared/jev.ts";
import type { JevProviderRequest } from "../jev/service.ts";
import type { InvestigationChoice, InvestigationEvidence } from "./investigation-evidence.ts";

const QUESTION = "investigation";
// The first dozen local cases can include several paths each. When the total
// comparison is too large, keep the full local analysis and skip this request.
const MAX_OPTIONS = 24;
const INSTRUCTIONS = [
  "Choose which supplied Home Assistant issue and verification path to examine first, based only on the anonymous evidence.",
  "Prefer a shared upstream issue when its affected inputs, rooms and active automation references support checking it first.",
  "Use the supplied category sequence, listed in suggested order, to distinguish verification paths.",
  "Counts reflect saved configuration or reporting evidence, not proof that equipment operated or that a rule caused an event.",
  "Case and path numbers are identifiers for this question only. If the facts cannot distinguish the best option, choose defer.",
].join(" ");

type JevInvestigation =
  | { kind: "single-path" | "ambiguous" }
  | { kind: "compare"; request: JevProviderRequest; pick: (answer: JevCheckChoice | undefined) => InvestigationChoice | null };

export function jevInvestigation(model: JevModel, evidence: InvestigationEvidence): JevInvestigation {
  const options = new Map<string, { choice: InvestigationChoice; facts: string }>();
  const distinct = new Map<string, number>();
  for (const { index, cause, inputs, groups, automations, rooms, paths } of evidence.projection.cases) {
    for (const { path, steps } of paths) {
      const facts = JSON.stringify([cause, inputs, groups, automations, rooms, steps]);
      distinct.set(facts, (distinct.get(facts) ?? 0) + 1);
      options.set(`case_${index}_path_${path}`, { choice: { case: index, path }, facts });
    }
  }
  if (options.size <= 1) return { kind: "single-path" };
  if (options.size > MAX_OPTIONS || distinct.size <= 1) return { kind: "ambiguous" };
  const criteria: Record<string, string> = { defer: "The supplied evidence does not establish a clear first choice." };
  for (const [option, { choice }] of options) {
    criteria[option] = `Examine case ${choice.case} using path ${choice.path} first.`;
  }
  return {
    kind: "compare",
    request: {
      model,
      state: evidence.projection,
      questions: { [QUESTION]: { type: "choice", instructions: INSTRUCTIONS, criteria } },
    },
    pick(answer) {
      if (!answer || answer.confidence < 0.7) return null;
      const option = options.get(answer.choice);
      if (!option || distinct.get(option.facts) !== 1) return null;
      const probability = answer.probabilities[answer.choice];
      const next = Math.max(...Object.entries(answer.probabilities).flatMap(([key, value]) => (key === answer.choice ? [] : [value])));
      return probability >= 0.65 && probability - next >= 0.15 ? option.choice : null;
    },
  };
}

export const JevInvestigationQuestion = QUESTION;
