// Loops (docs/design/automation-drafts.md): `mode: single` doesn't stop two
// automations from starting each other for ever. X leads to Y when something X
// controls, groups expanded, is in Y's triggers, or when X runs Y with
// automation.trigger, which runs a switched-off Y too. A loop through the physical
// world (heating, then a temperature sensor) isn't detected. Pure.

import { draftEntities, isDraftId, restartsItself, withMembers, type AutomationDraft } from "./automation-drafts.ts";

// One automation of the home, as automationLinks (handover.ts) gives it.
// `unreadable`: something it does couldn't be read; what could is still listed.
export type AutomationLinks = {
  id: string;
  entityId: string;
  name: string;
  on: boolean;
  controls: string[];
  // Entity ids of the automations it runs.
  runs?: string[];
  triggers: string[];
  unreadable: boolean;
};

export type DraftLoop = {
  // Refused: `names` is the cycle, the draft first. Otherwise a warning, and
  // `names` are the switched-off automations without which there would be none.
  loop: { refused: boolean; names: string[] } | null;
  unreadable: number;
};

type Node = { name: string; active: boolean; controls: readonly string[]; runs?: readonly string[]; triggers: readonly string[] };

function draftNode(draft: AutomationDraft): Node {
  const { triggers, targets } = draftEntities(draft);
  // A draft counts however it is switched: it can be turned on later.
  return { name: draft.alias, active: true, controls: targets, triggers };
}

// Breadth first from `start`: each node reached, with the one it was reached from.
function reach(start: number, edges: readonly (readonly number[])[], allowed: (n: number, from: number) => boolean): Map<number, number> {
  const from = new Map<number, number>();
  const queue = [start];
  for (let i = 0; i < queue.length; i++)
    for (const next of edges[queue[i]])
      if (!from.has(next) && (next === start || allowed(next, queue[i]))) {
        from.set(next, queue[i]);
        if (next !== start) queue.push(next);
      }
  return from;
}

export function draftLoop(input: {
  // The draft's own automation id: what is installed under it is replaced.
  id: string;
  draft: AutomationDraft;
  automations: readonly AutomationLinks[];
  // Drafts waiting in Changes; each replaces what is installed under its id.
  queued?: readonly { id: string; draft: AutomationDraft }[];
  members: (entityId: string) => readonly string[];
}): DraftLoop {
  const queued = (input.queued ?? []).filter((q) => q.id !== input.id);
  const replaced = new Set([input.id, ...queued.map((q) => q.id)]);
  const others = input.automations.filter((a) => !replaced.has(a.id));
  // The draft is node 0.
  const nodes: Node[] = [
    draftNode(input.draft),
    ...queued.map((q) => draftNode(q.draft)),
    ...others.map((a) => ({ name: a.name, active: a.on || isDraftId(a.id), controls: a.controls, runs: a.runs, triggers: a.triggers })),
  ];
  const expand = (ids: readonly string[]) => new Set(ids.flatMap((id) => [...withMembers(id, input.members)]));
  const startedBy = new Map<string, number[]>();
  const start = (id: string, n: number) => startedBy.set(id, [...(startedBy.get(id) ?? []), n]);
  nodes.forEach((node, n) => {
    for (const id of expand(node.triggers)) start(id, n);
  });
  // Which node each automation entity is. A draft being replaced keeps the
  // entity it is installed as.
  const drafts = [input.id, ...queued.map((q) => q.id)];
  const nodeOf = new Map<string, number[]>();
  const is = (entityId: string, n: number) => nodeOf.set(entityId, [...(nodeOf.get(entityId) ?? []), n]);
  drafts.forEach((id, n) => input.automations.filter((a) => a.id === id).forEach((a) => is(a.entityId, n)));
  others.forEach((a, n) => is(a.entityId, drafts.length + n));
  const runs = nodes.map((node) => new Set((node.runs ?? []).flatMap((id) => nodeOf.get(id) ?? [])));
  const edges = nodes.map((node, n) => [...new Set([...[...expand(node.controls)].flatMap((id) => startedBy.get(id) ?? []), ...runs[n]])]);
  // The draft's edge to itself follows the rule draftContextError uses.
  if (!input.draft.actions.some((a) => a.type === "service" && restartsItself(input.draft, a, input.members))) edges[0] = edges[0].filter((n) => n !== 0);

  const unreadable = others.filter((a) => a.unreadable).length;
  // What is run runs, switched on or not.
  const running = reach(0, edges, (n, from) => nodes[n].active || runs[from].has(n));
  if (running.has(0)) {
    const path: string[] = [];
    for (let n = running.get(0)!; n !== 0; n = running.get(n)!) path.unshift(nodes[n].name);
    return { loop: { refused: true, names: [nodes[0].name, ...path] }, unreadable };
  }
  const forward = reach(0, edges, () => true);
  if (!forward.has(0)) return { loop: null, unreadable };
  const reversed: number[][] = nodes.map(() => []);
  edges.forEach((to, n) => to.forEach((m) => reversed[m].push(n)));
  const back = reach(0, reversed, () => true);
  const off = nodes.filter((node, n) => !node.active && forward.has(n) && back.has(n)).map((node) => node.name);
  return { loop: { refused: false, names: off.sort() }, unreadable };
}

// Why a draft with this cycle is refused, on the draft route and at Apply.
export function loopRefusal(names: readonly string[], automations: readonly AutomationLinks[]): { message: string; note?: string } {
  const message = `This would start itself again, through: ${names.join(", ")}.`;
  // A recipe's blueprint triggers on all its entity inputs, not only the obvious one.
  const recipe = automations.some((a) => names.includes(a.name) && /^taxis_(?!draft_|buttons_)/.test(a.id));
  return recipe ? { message, note: "A recipe counts with all its inputs, its pause switch and light sensor included." } : { message };
}

// The switched-on automations a draft starts: those with one of its targets in
// their triggers. A warning, not a refusal: one of them may open a door.
export function draftStarts(input: {
  id: string;
  draft: AutomationDraft;
  automations: readonly AutomationLinks[];
  members: (entityId: string) => readonly string[];
}): string[] {
  const expand = (ids: readonly string[]) => ids.flatMap((id) => [...withMembers(id, input.members)]);
  const targets = new Set(expand(draftEntities(input.draft).targets));
  const started = input.automations.filter((a) => a.id !== input.id && a.on && expand(a.triggers).some((id) => targets.has(id)));
  return [...new Set(started.map((a) => a.name))].sort((a, b) => a.localeCompare(b));
}
