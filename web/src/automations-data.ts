// The rows of the Automations page: every automation in the home, in one list.
// Pure. It only says what the facts it is given show: what can't be read is
// unknown, never on or off.
import { describeAutomation, hierarchyLookup } from "../../shared/automation-words.ts";
import { isDraftId } from "../../shared/automation-drafts.ts";
import type { HandoverRow } from "../../shared/handover.ts";
import type { HealthFinding } from "../../shared/health/types.ts";
import type { OwnControls } from "../../shared/room-possibilities.ts";
import type { Change, EntityItem, Hierarchy } from "../../shared/types.ts";
import { bothOn, sameJobOn } from "./go-live-data.ts";

export const WHOSE = { taxis: "Made by Taxis", yours: "Yours", described: "From your description", button: "Button" } as const;
export type Whose = keyof typeof WHOSE;

export type AutomationGroup = "attention" | "on" | "off";
export const GROUP_TITLES: Record<AutomationGroup, string> = { attention: "Needs attention", on: "On", off: "Off" };

export type AutomationRow = {
  entityId: string;
  name: string;
  // "" when it is in no area.
  areaId: string;
  room: string;
  whose: Whose;
  state: "on" | "off" | "unknown";
  disabled: boolean;
  // The names of what it controls, "checking" while that is read, "unknown" when
  // the targets of the user's own can't be read, and null when there is nothing to say.
  controls: string[] | "checking" | "unknown" | null;
  // One sentence of what it does, when its configuration was summarized.
  does: string | null;
  // Only a button or remote starts it.
  pressed: boolean;
  lastRun: string | null;
  attention: string | null;
  group: AutomationGroup;
  // What Go live offers for it, and the id of its row there.
  action: { kind: "go-live" | "resolve" | "hand-back"; automationId: string } | null;
  // A change to it is waiting on the Changes page.
  waiting: boolean;
};

export type AutomationFacts = {
  // Null while loading, and when it can't be read.
  handover: readonly HandoverRow[] | null;
  handoverLoading: boolean;
  // Config ids of Taxis automations that are behind what Taxis would make now.
  outOfDate: ReadonlySet<string>;
  controls: OwnControls;
  // Null until Health has results. This never starts a scan.
  findings: readonly HealthFinding[] | null;
  changes: readonly Change[];
};

export function whoseIs(configId: string | null): Whose {
  if (isDraftId(configId as unknown)) return "described";
  if (configId?.startsWith("taxis_buttons_")) return "button";
  return configId?.startsWith("taxis_") ? "taxis" : "yours";
}

function stateOf(e: EntityItem): AutomationRow["state"] {
  if (e.disabled) return "off";
  return !e.restored && (e.state === "on" || e.state === "off") ? e.state : "unknown";
}

function notLoaded(e: EntityItem): string | null {
  if (e.disabled) return null;
  if (e.restored) return "Home Assistant no longer loads it.";
  if (e.state === "unavailable") return "It is unavailable in Home Assistant.";
  return e.state === "on" || e.state === "off" ? null : "Taxis can't tell whether it is on or off.";
}

// The first Health problem that names each automation, by entity id and config id.
function problems(findings: readonly HealthFinding[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of findings) {
    if (f.severity === "info") continue;
    const item = f.item?.kind === "automation" ? [f.item.entityId, f.item.id] : [];
    for (const id of [...item, f.entity, ...(f.entities ?? [])]) if (id && !out.has(id)) out.set(id, `Health found a problem: ${f.title.replace(/\.$/, "")}.`);
  }
  return out;
}

export function automationRows(h: Hierarchy, facts: AutomationFacts): AutomationRow[] {
  const rows = facts.handover ?? [];
  const handover = new Map(rows.map((row) => [row.automationId, row]));
  // The user's automations that are on beside a Taxis one that does the same job.
  const beside = new Map<string, HandoverRow>();
  for (const row of rows) {
    if (row.status !== "live" || h.entities[row.entityId]?.state !== "on") continue;
    for (const other of sameJobOn(row)) beside.set(other.entityId, row);
  }
  const health = problems(facts.findings ?? []);
  const waiting = new Set(facts.changes.filter((c) => c.kind === "automation" || c.kind === "entity").map((c) => c.targetId));
  const nameOf = (id: string) => h.entities[id]?.name ?? id;
  const look = hierarchyLookup(h);
  const summaries = typeof facts.controls === "string" ? undefined : facts.controls.summaries;

  return Object.values(h.entities)
    .filter((e) => e.domain === "automation")
    .map((e): AutomationRow => {
      const configId = e.automationId ?? null;
      const whose = whoseIs(configId);
      const row = configId ? handover.get(configId) : undefined;
      const state = stateOf(e);
      const areaId = e.areaId ?? row?.areaId ?? "";
      const taxisBesideOn = row && row.status === "live" && state === "on" ? sameJobOn(row) : [];
      const yoursBesideOn = state === "on" ? beside.get(e.entityId) : undefined;
      const attention =
        notLoaded(e) ??
        (row?.status === "interrupted" ? "Switching it over stopped halfway." : null) ??
        (taxisBesideOn.length ? `It and your own “${taxisBesideOn[0].name}” are both on for the same job.` : null) ??
        (yoursBesideOn ? `It and “${yoursBesideOn.name}” from Taxis are both on for the same job.` : null) ??
        (row?.status === "blocked" ? ["Taxis can't switch it over yet.", row.blockers[0]].filter(Boolean).join(" ") : null) ??
        (configId && facts.outOfDate.has(configId) ? "It is out of date. Update it under Ready-made." : null) ??
        health.get(e.entityId) ??
        (configId ? health.get(configId) : undefined) ??
        null;

      let controls: AutomationRow["controls"] = null;
      let pressed = false;
      if (whose === "yours") {
        if (facts.controls === "loading") controls = "checking";
        else if (facts.controls === "failed") controls = "unknown";
        else {
          const started = facts.controls.pressed?.[e.entityId];
          const ids = facts.controls.controls[e.entityId] ?? started;
          pressed = Boolean(started);
          controls = ids ? ids.map(nameOf) : facts.controls.unread?.includes(e.entityId) ? "unknown" : null;
        }
      } else if (whose === "taxis") {
        if (row?.outputs.length) controls = row.outputs.map((ref) => ref.name);
        else if (facts.handoverLoading) controls = "checking";
      }

      let kind: NonNullable<AutomationRow["action"]>["kind"] | null = null;
      if (row?.status === "ready" && state === "off") kind = "go-live";
      else if (row && bothOn(row)) kind = "resolve";
      else if (row?.status === "live" || row?.status === "interrupted") kind = "hand-back";
      else if (yoursBesideOn) kind = "resolve";
      const target = row ?? yoursBesideOn;

      return {
        entityId: e.entityId,
        name: e.name,
        areaId,
        room: h.areas[areaId]?.name ?? row?.areaName ?? (row && row.areaId === null ? "Whole house" : "No room"),
        whose,
        state,
        disabled: e.disabled,
        controls,
        does: summaries && Object.hasOwn(summaries, e.entityId) ? describeAutomation(summaries[e.entityId], look).sentence : null,
        pressed,
        lastRun: row?.lastRun ?? null,
        attention,
        group: attention ? "attention" : state === "on" ? "on" : "off",
        action: kind && target ? { kind, automationId: target.automationId } : null,
        waiting: waiting.has(e.entityId) || (configId !== null && waiting.has(configId)),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.entityId.localeCompare(b.entityId));
}

// Null when the row has nothing to say about it.
export function controlsText({ controls, pressed }: Pick<AutomationRow, "controls" | "pressed">): string | null {
  if (controls === null) return null;
  if (controls === "checking") return "Controls: Checking…";
  if (controls === "unknown") return "Controls: Taxis can't tell";
  const names = `${controls.slice(0, 3).join(", ")}${controls.length > 3 ? ` and ${controls.length - 3} more` : ""}`;
  return `${pressed ? "Started by a button · " : ""}Controls: ${names}`;
}

// A long "Off" list starts closed, unless the viewer is looking for something.
export const startsClosed = (group: AutomationGroup, rows: number, filtering: boolean) => group === "off" && rows > 10 && !filtering;

export function filterRows(rows: readonly AutomationRow[], query: string, areas: ReadonlySet<string>, whose: Whose | ""): AutomationRow[] {
  const wanted = query.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (!areas.size || areas.has(row.areaId)) &&
      (!whose || row.whose === whose) &&
      (!wanted || `${row.name} ${row.entityId} ${row.room} ${row.does ?? ""}`.toLowerCase().includes(wanted)),
  );
}

export const groupAutomations = (rows: readonly AutomationRow[]) =>
  (Object.keys(GROUP_TITLES) as AutomationGroup[]).map((key) => ({ key, title: GROUP_TITLES[key], rows: rows.filter((row) => row.group === key) }));
