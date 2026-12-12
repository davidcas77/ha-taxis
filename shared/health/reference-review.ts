import { entityIdsIn, idsInString } from "../health-scan.ts";
import { isObject } from "./context.ts";
import type { HealthReferenceReview, HealthReferenceRole } from "./types.ts";

const list = (value: unknown) => (Array.isArray(value) ? value : value == null ? [] : [value]);

// Record only fields whose meaning is known from the rule structure. Anything
// the general scan still finds elsewhere (e.g. in a template) needs manual review.
export function referenceReview(config: unknown, ids: readonly string[], domains: ReadonlySet<string>): Record<string, HealthReferenceReview> {
  const review = Object.fromEntries(ids.map((id) => [id, { locations: [], otherUses: false }])) as Record<string, HealthReferenceReview>;
  if (!ids.length) return review;

  const take = (node: Record<string, unknown>, key: string, role: HealthReferenceRole, path: string) => {
    const written = list(node[key]);
    if (written.length === 0 || !written.every((value) => typeof value === "string" && !value.includes("{{") && !value.includes("{%"))) return;
    const literalIds = written.map((value) => idsInString(value, domains));
    if (literalIds.some((part) => !part.length)) return;
    const fieldIds = new Set(literalIds.flat());
    const matches = ids.filter((id) => fieldIds.has(id));
    for (const id of matches) review[id].locations.push({ role, path: path + " · " + key });
    if (matches.length) delete node[key];
  };

  const steps = (value: unknown, role: HealthReferenceRole, parent = "") =>
    list(value).map((step, index): unknown => {
      if (!isObject(step)) return step;
      const title = role === "trigger" ? "Trigger" : role === "condition" ? "Condition" : "Action";
      const path = parent + title + " " + (index + 1);
      const left = { ...step };

      if (role === "trigger") {
        const kind = step.trigger ?? step.platform;
        if (kind === "state" || kind === "numeric_state") take(left, "entity_id", role, path);
        if (kind === "numeric_state") {
          take(left, "above", role, path);
          take(left, "below", role, path);
        }
      } else if (role === "condition" || typeof step.condition === "string") {
        if (step.condition === "state" || step.condition === "numeric_state") take(left, "entity_id", "condition", path);
        if (step.condition === "numeric_state") {
          take(left, "above", "condition", path);
          take(left, "below", "condition", path);
        }
        if (["and", "or", "not"].includes(String(step.condition))) left.conditions = steps(step.conditions, "condition", path + " › ");
      } else {
        const service = step.action ?? step.service ?? step.perform_action;
        if (typeof service === "string" && /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/.test(service)) {
          take(left, "entity_id", "target", path);
          for (const key of ["target", "data"]) {
            if (!isObject(step[key])) continue;
            const target = { ...step[key] };
            take(target, "entity_id", "target", path + " · " + key);
            left[key] = target;
          }
        }
        for (const [field, fieldRole] of [
          ["sequence", "target"],
          ["if", "condition"],
          ["then", "target"],
          ["else", "target"],
          ["default", "target"],
          ["parallel", "target"],
          ["wait_for_trigger", "trigger"],
        ] as const) {
          if (Object.hasOwn(step, field)) left[field] = steps(step[field], fieldRole, path + " › " + field + " › ");
        }
        if (Array.isArray(step.choose)) {
          left.choose = step.choose.map((choice, branch) => {
            if (!isObject(choice)) return choice;
            const label = path + " › Choose " + (branch + 1) + " › ";
            return {
              ...choice,
              conditions: steps(choice.conditions, "condition", label),
              sequence: steps(choice.sequence, "target", label),
            };
          });
        }
        if (isObject(step.repeat)) {
          const label = path + " › Repeat › ";
          left.repeat = {
            ...step.repeat,
            while: steps(step.repeat.while, "condition", label + "while › "),
            until: steps(step.repeat.until, "condition", label + "until › "),
            sequence: steps(step.repeat.sequence, "target", label),
          };
        }
      }
      return left;
    });

  const other = isObject(config) ? { ...config } : config;
  if (isObject(other)) {
    for (const [section, role] of [
      ["triggers", "trigger"],
      ["trigger", "trigger"],
      ["conditions", "condition"],
      ["condition", "condition"],
      ["actions", "target"],
      ["action", "target"],
      ["sequence", "target"],
    ] as const) {
      if (Object.hasOwn(other, section)) other[section] = steps(other[section], role);
    }
  }
  const unseen = entityIdsIn(other, domains);
  for (const id of ids) review[id].otherUses = unseen.has(id);
  return review;
}
