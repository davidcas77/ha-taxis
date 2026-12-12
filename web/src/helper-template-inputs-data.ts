import { ENTITY_ID_RE } from "../../shared/changes.ts";
import type { Change, Hierarchy } from "../../shared/types.ts";
import { helperInput } from "./helper-evidence-data.ts";

const STATE_FUNCTIONS = new Set(["states", "is_state", "state_attr", "is_state_attr", "has_value"]);
const BLOCK = /\{#[\s\S]*?#\}|\{%-?\s*raw\s*-?%\}[\s\S]*?\{%-?\s*endraw\s*-?%\}|\{\{([\s\S]*?)\}\}|\{%([\s\S]*?)%\}/g;
const TOKEN = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\w+|[^\s]/g;
const QUOTED = /^(['"])([a-z0-9_.]+)\1$/;

// Recognize common literal state lookups. Jinja is never evaluated, and
// arguments built from variables, filters, or concatenation are left out.
export function templateInputIds(source: string): string[] {
  const ids = new Set<string>();
  const add = (value: string | undefined) => {
    if (value && ENTITY_ID_RE.test(value)) ids.add(value);
  };
  for (const [, expression, statement] of source.matchAll(BLOCK)) {
    const tokens = (expression ?? statement)?.match(TOKEN) ?? [];
    for (let i = 0; i < tokens.length; i++) {
      const current = tokens[i];
      if (tokens[i - 1] === "." || !STATE_FUNCTIONS.has(current)) continue;
      const [, first, second, third, fourth] = tokens.slice(i, i + 5);
      if (first === "(" && (third === "," || third === ")")) add(QUOTED.exec(second)?.[2]);
      if (current !== "states") continue;
      if (first === "[" && third === "]") add(QUOTED.exec(second)?.[2]);
      if (first === "." && third === "." && fourth && tokens[i + 5] !== "(") add(second + "." + fourth);
    }
  }
  return [...ids];
}

export function templateInputStates(h: Hierarchy, ids: readonly string[], changes: readonly Change[]) {
  return ids.map((id) => {
    const { entity, state } = helperInput(h, id);
    const pending = changes.some((change) => {
      if (change.kind === "entity")
        return (change.targetId === id && ("disabled_by" in change.after || "new_entity_id" in change.after)) || change.after.new_entity_id === id;
      if (change.kind === "helper") return change.targetId === id || change.after.entity_id === id;
      return change.kind === "device" && entity?.deviceId === change.targetId && "disabled_by" in change.after;
    });
    const label = pending
      ? "Pending change"
      : state === "Reporting"
        ? (entity?.state ?? "No state reported")
        : state === "No usable state"
          ? entity?.restored
            ? "Restored state"
            : entity?.state === "unknown"
              ? "Unknown"
              : "No state reported"
          : state;
    return { id, entity, label, reporting: !pending && state === "Reporting" };
  });
}
