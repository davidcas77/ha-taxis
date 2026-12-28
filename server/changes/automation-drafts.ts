// Applying an automation made from a description (docs/design/automation-drafts.md,
// "Installing"), and what both this and the draft route judge it against.
//
// Every check is made again here, on data read now: the change may have waited,
// and a client may have written it. A failing draft doesn't stop the others.

import { isDeepStrictEqual } from "node:util";

import { draftLoop, draftStarts, loopRefusal, type AutomationLinks } from "../../shared/automation-draft-loop.ts";
import {
  canonicalConfig,
  draftConfig,
  draftContextError,
  draftShapeError,
  installedDraft,
  isDraftId,
  type AutomationDraft,
  type DraftEntity,
  type DraftHouse,
} from "../../shared/automation-drafts.ts";
import { validButtonMap } from "../../shared/buttons.ts";
import { HOUSE_AREAS_OCCUPIED_ID, HOUSE_HELPER_IDS, HOUSE_OCCUPIED_ID } from "../../shared/climate.ts";
import { automationLinks } from "../../shared/handover.ts";
import type { InventorySettings } from "../../shared/inventory.ts";
import { areaCodes, type NamingSettings } from "../../shared/naming.ts";
import type { ParameterSettings } from "../../shared/parameters.ts";
import { runtimeIds } from "../../shared/recipes.ts";
import { resolveSpaces, spaceIds } from "../../shared/spaces.ts";
import type { Change, Hierarchy } from "../../shared/types.ts";
import { buttonHash } from "../buttons/identity.ts";
import { buttonConfig } from "../buttons/mapping.ts";
import { READS } from "../ha/registry.ts";
import { healthSnapshot } from "../health/assemble.ts";
import { buildHierarchy, type RawRegistry } from "../model/hierarchy.ts";
import { rewrite } from "../references/rewrite.ts";
import { snapshot, type SnapItem } from "../references/snapshot.ts";
import type { Outcome } from "./apply.ts";
import type { RecipeIO, RecipeWs } from "./recipes.ts";

export type DraftSettings = { inventory: InventorySettings; naming: NamingSettings; parameters: ParameterSettings };

export type CoverClasses = Record<string, NonNullable<DraftEntity["coverClasses"]>>;

export type DraftData = DraftSettings & {
  raw: RawRegistry;
  hierarchy: Hierarchy;
  // The stored configs of the automations, scripts and scenes.
  items: readonly SnapItem[];
  // The change list: its recipes and button maps count as installed.
  changes: readonly Change[];
  renamed?: ReadonlyMap<string, string>;
};

const record = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const number = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

/** Every service Home Assistant has, as "domain.name". */
export async function readDraftServices(ha: Pick<RecipeWs, "command">): Promise<string[]> {
  const all = await ha.command<unknown>("get_services");
  if (!record(all)) throw new Error("Home Assistant's list of actions wasn't readable.");
  return Object.entries(all).flatMap(([domain, names]) => (record(names) ? Object.keys(names).map((name) => `${domain}.${name}`) : []));
}

/**
 * The classes of the covers these drafts open or move, from their registry
 * entries. One that isn't answered for stays out, and so is refused.
 */
export async function readCoverClasses(ha: Pick<RecipeWs, "command">, drafts: readonly AutomationDraft[]): Promise<CoverClasses> {
  const ids = [
    ...new Set(
      drafts.flatMap((d) =>
        d.actions.flatMap((a) => (a.type === "service" && (a.service === "cover.open_cover" || a.service === "cover.set_cover_position") ? [a.entityId] : [])),
      ),
    ),
  ];
  const out: CoverClasses = {};
  for (let i = 0; i < ids.length; i += 100) {
    try {
      const entries = await ha.command<unknown>("config/entity_registry/get_entries", { entity_ids: ids.slice(i, i + 100) });
      if (!record(entries)) continue;
      for (const [id, entry] of Object.entries(entries))
        // A class left out of the entry is unread, not unset.
        if (record(entry) && [entry.device_class, entry.original_device_class].every((c) => c === null || typeof c === "string"))
          out[id] = { chosen: text(entry.device_class), original: text(entry.original_device_class) };
    } catch {
      // Unread: the drafts that open these covers are refused.
    }
  }
  return out;
}

// Taxis's own runtime helpers and every pause and mode switch. Not its light
// groups: a draft may switch a room's lights.
function taxisIds({ hierarchy: h, naming, parameters, changes, items }: DraftData): Set<string> {
  const out = new Set<string>([...HOUSE_HELPER_IDS, HOUSE_OCCUPIED_ID, HOUSE_AREAS_OCCUPIED_ID]);
  const codes = areaCodes(h, naming);
  for (const area of Object.values(h.areas)) {
    const { code } = codes[area.id];
    for (const id of [...Object.values(runtimeIds(code)), ...Object.values(runtimeIds(code, h, area.id, changes))]) out.add(id);
  }
  for (const space of resolveSpaces(h, changes)) {
    if (space.id.startsWith("new:")) continue;
    const ids = spaceIds(space.id);
    for (const id of [ids.away, ids.sleep, ids.guest, ids.pause, ids.areasOccupied, ids.occupied]) out.add(id);
  }
  // The switches the user picked in Parameters instead of Taxis's own, at any level.
  const picked = (v: unknown) => {
    if (!record(v)) return;
    for (const [key, value] of Object.entries(v))
      if (/^(away|sleep|guest)_mode_entity$/.test(key) && typeof value === "string") out.add(value);
      else picked(value);
  };
  picked(parameters);
  // The pause switch each recipe was given, installed or waiting.
  for (const config of [...items.map((i) => i.config), ...changes.map((c) => c.after)]) {
    const use = record(config) ? config.use_blueprint : undefined;
    const input = record(use) ? use.input : undefined;
    if (record(input) && typeof input.pause_switch === "string") out.add(input.pause_switch);
  }
  return out;
}

/** The house a draft is judged against (draftContextError). */
export function draftHouse(data: DraftData, services: readonly string[], covers: CoverClasses): DraftHouse {
  const states = new Map(data.raw.states.map((s) => [s.entity_id, s]));
  const entities = Object.fromEntries(
    Object.entries(data.hierarchy.entities).map(([id, entity]): [string, DraftEntity] => {
      const attributes = states.get(id)?.attributes as Record<string, unknown> | undefined;
      return [
        id,
        {
          ...entity,
          supportedFeatures: number(attributes?.supported_features),
          minTemp: number(attributes?.min_temp),
          maxTemp: number(attributes?.max_temp),
          coverClasses: Object.hasOwn(covers, id) ? covers[id] : undefined,
        },
      ];
    }),
  );
  return { entities, services, taxisIds: taxisIds(data) };
}

// What the recipes and button maps waiting in Changes will be, as far as the
// loop check needs it. Each counts beside what is installed now, and as on.
function queued(changes: readonly Change[], renamed: ReadonlyMap<string, string>) {
  return changes.flatMap((c) => {
    if (c.kind !== "automation" || c.after.draft) return [];
    const alias = String(c.after.alias);
    const config = validButtonMap(c.after.button_map)
      ? buttonConfig(c.targetId, alias, c.after.button_map)
      : { id: c.targetId, alias, use_blueprint: c.after.use_blueprint };
    const entityId = `automation.taxis_queued_${c.id}`;
    const item: SnapItem = {
      kind: "automation",
      id: c.targetId,
      entityId,
      name: alias,
      urlPath: null,
      editable: true,
      yaml: false,
      config: rewrite(config, renamed).value,
    };
    return [{ item, state: { entity_id: entityId, state: "on", attributes: {} } }];
  });
}

/** Every automation of the home, for draftLoop and draftStarts. */
export function draftAutomations(data: DraftData): AutomationLinks[] {
  const waiting = queued(data.changes, data.renamed ?? new Map());
  return automationLinks({
    snapshot: healthSnapshot(
      { states: [...data.raw.states, ...waiting.map((w) => w.state)] },
      data.hierarchy,
      { items: [...data.items, ...waiting.map((w) => w.item)], notes: [] },
      null,
    ),
    inventory: data.inventory,
    naming: data.naming,
    parameters: data.parameters,
    changes: [...data.changes],
    now: Date.now(),
  });
}

// Why the check couldn't be made, in words for the user.
class Unread extends Error {
  constructor(what: string) {
    super(`Taxis couldn't read ${what} before Apply, so it couldn't check this. Nothing was sent.`);
  }
}

// What Home Assistant's config API takes; anything else was written in YAML.
const CONFIG_ID = /^[A-Za-z0-9_-]{1,255}$/;

// The stored configs of automations, scripts and scenes. Throws when one that
// should be readable isn't: a loop could run through it.
async function readItems(raw: RawRegistry, io: RecipeIO): Promise<SnapItem[]> {
  const states = raw.states.filter((s) => {
    const id = (s.attributes as { id?: unknown } | undefined)?.id;
    return !/^(automation|scene)\./.test(s.entity_id) || (typeof id === "string" && CONFIG_ID.test(id));
  });
  // No dashboards: nothing in them starts an automation.
  const none = { command: async <T>() => null as T };
  const { items } = await snapshot({ ha: none, rest: io.configReads ?? io.rest }, states, raw.entities);
  const bad = items.find((i) => i.kind !== "dashboard" && i.config === null && !i.yaml);
  if (bad) throw new Unread(`the ${bad.kind} “${bad.name}”`);
  return items;
}

/** The `expected` of a stored config: what GET sends and Apply compares. */
export const draftHash = (config: unknown) => buttonHash(canonicalConfig(config));

export async function applyDraftChanges(all: Change[], io: RecipeIO): Promise<Outcome[]> {
  const changes = all.filter((c) => c.kind === "automation" && !!c.after.draft);
  if (!changes.length) return [];
  const fail = (c: Change, message: string, note?: string): Outcome => ({ changeId: c.id, ok: false, message, ...(note ? { details: [note] } : {}) });
  const settings = io.settings;
  if (!settings) return changes.map((c) => fail(c, "Taxis's settings weren't available to check this, so nothing was sent."));
  const renamed = io.renamed ?? new Map<string, string>();
  const drafts = changes.map((c) => ({
    c,
    draft: (renamed.size ? rewrite(c.after.draft, renamed).value : c.after.draft) as AutomationDraft,
  }));
  // Turning an installed draft off is never refused by the house, and needs none
  // of the reads below: only new drafts and ones switched on do.
  const off = (d: AutomationDraft) => d.expected !== null && d.enabled === false;
  const judged = drafts.filter((d) => !draftShapeError(d.draft) && !off(d.draft));

  let read: { house: DraftHouse; automations: AutomationLinks[]; raw: RawRegistry } | null = null;
  let unread = new Unread("every automation and the house").message;
  const needed = <T>(what: string, reading: Promise<T>) =>
    reading.catch((e) => {
      throw e instanceof Unread ? e : new Unread(what);
    });
  if (judged.length)
    try {
      const raw = await needed("Home Assistant's entities and states", io.readFresh(READS.hierarchy));
      const data: DraftData = {
        ...settings,
        raw,
        hierarchy: buildHierarchy(raw, new Date().toISOString()),
        items: await readItems(raw, io),
        changes: all,
        renamed,
      };
      const covers = await readCoverClasses(
        io.ha,
        judged.map((d) => d.draft),
      );
      const services = await needed("Home Assistant's list of actions", readDraftServices(io.ha));
      read = { house: draftHouse(data, services, covers), automations: draftAutomations(data), raw };
    } catch (e) {
      if (e instanceof Unread) unread = e.message;
      // Those drafts are refused below; turning one off goes on.
    }
  const members = (id: string) => (read && Object.hasOwn(read.house.entities, id) ? read.house.entities[id].members : []);
  const inverse = new Map([...renamed].map(([from, to]) => [to, from]));
  const outcomes: Outcome[] = [];

  // First what each would write, so that the loop check sees the ones that can be.
  const ready: { c: Change; draft: AutomationDraft; write: boolean }[] = [];
  for (const { c, draft } of drafts) {
    try {
      const id = c.targetId;
      const bad = isDraftId(id) ? draftShapeError(draft) : "That isn't a draft's id.";
      if (bad) throw new Error(bad);
      if (!off(draft)) {
        if (!read) throw new Error(unread);
        const refused = draftContextError(draft, read.house);
        if (refused) throw new Error(refused);
      }
      const stored = await io.rest.get("automation", id);
      const same = stored !== null && draftHash(stored) === draftHash(draftConfig(id, draft));
      // On in the config, but switched off since: saving the same again wouldn't switch it on.
      // Home Assistant doesn't load an identical config again, so initial_state alone wouldn't.
      const stopped = draft.enabled && read!.raw.states.some((s) => s.attributes?.id === id && s.state === "off");
      if (!same && draft.expected === null) {
        if (stored !== null || read!.raw.states.some((s) => s.entity_id.startsWith("automation.") && s.attributes?.id === id))
          throw new Error("Home Assistant already has an automation with this id. Make the draft again.");
      } else if (!same) {
        const found = stored && installedDraft(id, stored);
        if (!found || found.kind !== "untouched")
          throw new Error("This automation is gone or was edited in Home Assistant, so Taxis doesn't change it. Refresh before applying.");
        if (!isDeepStrictEqual({ ...found.draft, enabled: draft.enabled, expected: draft.expected }, draft))
          throw new Error("A change to an installed draft can only switch it on or off.");
        // A rename earlier in this Apply may have rewritten what was reviewed.
        const reviewed = [stored, inverse.size ? rewrite(stored, inverse).value : stored];
        if (!reviewed.some((config) => draftHash(config) === draft.expected))
          throw new Error("This automation changed since it was reviewed. Refresh before applying.");
      }
      ready.push({ c, draft, write: !same || stopped });
    } catch (e) {
      outcomes.push(fail(c, e instanceof Error ? e.message : "Could not check this automation."));
    }
  }

  const together = ready.map((r) => ({ id: r.c.targetId, draft: r.draft }));
  for (const { c, draft, write } of ready) {
    const id = c.targetId;
    let note: string | undefined;
    try {
      // Only one that was read can be judged; turning off isn't.
      const judge = off(draft) ? null : read!.automations;
      const loop = judge && draftLoop({ id, draft, automations: judge, queued: together, members }).loop;
      if (loop?.refused) {
        const why = loopRefusal(loop.names, judge!);
        note = why.note;
        throw new Error(why.message);
      }
      const desired = draftConfig(id, draft);
      if (write) {
        // Home Assistant doesn't load an identical config again (util.py,
        // _automation_matches_config), so it goes off first, then as asked.
        const current = await io.rest.get("automation", id);
        if (current !== null && draftHash(current) === draftHash(desired)) await io.rest.post("automation", id, draftConfig(id, { ...draft, enabled: false }));
        await io.rest.post("automation", id, desired);
      }
      const want = draft.enabled ? "on" : "off";
      let checked = false;
      let seen: string | undefined;
      for (let attempt = 0; attempt < 4 && !checked; attempt++) {
        if (attempt) await (io.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(500);
        const stored = await io.rest.get("automation", id);
        const fresh = await io.readFresh(READS.states);
        const state = fresh.states.find((s) => s.entity_id.startsWith("automation.") && s.attributes?.id === id);
        checked = stored !== null && draftHash(stored) === draftHash(desired);
        seen = state?.state;
        checked &&= seen === want;
      }
      // Nothing was written: it was switched on in Home Assistant itself.
      if (!checked && !write && want === "off" && seen === "on")
        throw new Error("Home Assistant has it on although it is saved as off. Use Turn off on the Describe tab.");
      if (!checked) throw new Error(`Saved, but the automation could not be read back as loaded and ${want}. Check Home Assistant before retrying.`);
      const starts = judge ? draftStarts({ id, draft, automations: judge, members }) : [];
      outcomes.push({
        changeId: c.id,
        ok: true,
        message: `Automation saved and checked: it is ${want}.${starts.length ? ` What it switches also starts: ${starts.join(", ")}.` : ""}`,
        ...(loop ? { details: [`It makes a loop once these are switched on: ${loop.names.join(", ")}.`] } : {}),
      });
    } catch (e) {
      outcomes.push(fail(c, e instanceof Error ? e.message : "Could not apply this automation.", note));
    }
  }
  return outcomes;
}
