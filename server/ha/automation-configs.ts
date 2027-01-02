import type { RawState } from "../model/hierarchy.ts";
import type { HaConfig, RestApi } from "./rest.ts";
import type { HaSocket } from "./socket.ts";

// Automation configs for display, without a REST request for each. Home
// Assistant answers GET /config/automation/config/<id> one at a time (100 to 200
// ms each); the WebSocket read automation/config answers from memory. For an
// automation made in the UI that answer is the stored config. A blueprint one
// comes back expanded, without use_blueprint, so REST is still asked for it, and
// that answer is kept until the expanded config changes. Anything in doubt goes
// to REST. Never used for a fresh read or a write.

type Deps = {
  ha: Pick<HaSocket, "command">;
  rest: Pick<RestApi, "get">;
  // The last completed home read: its states say which entity has which config id.
  home: () => { raw: { states: RawState[] } } | null;
  clock: () => number;
  ttlMs: number;
  generation: () => number;
};

// Ids Home Assistant's editor (13 digits) and Taxis give. Others may be YAML.
const PLAIN_ID = /^(\d{13}$|taxis_)/;

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

// The same text whatever order the keys came in.
const fingerprint = (v: unknown): string =>
  JSON.stringify(v, (_key, value: unknown) => (isObject(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value));

export class AutomationConfigs implements Pick<RestApi, "get"> {
  // The automations made from a blueprint; null when that couldn't be read.
  private blueprints: { at: number; home: object; value: Promise<Set<string> | null> } | null = null;
  private readonly kept = new Map<string, { print: string; config: HaConfig }>();

  constructor(private readonly deps: Deps) {}

  clear(): void {
    this.blueprints = null;
    this.kept.clear();
  }

  async get(...[kind, id]: Parameters<RestApi["get"]>): Promise<HaConfig | null> {
    const { ha, rest } = this.deps;
    const home = this.deps.home();
    if (kind !== "automation" || !home) return rest.get(kind, id);
    const matches = home.raw.states.filter((s) => s.entity_id.startsWith("automation.") && (s.attributes as { id?: unknown } | undefined)?.id === id);
    if (matches.length !== 1) return rest.get(kind, id);
    const entityId = matches[0].entity_id;

    const generation = this.deps.generation();
    const fromBlueprint = await this.fromBlueprint(home);
    if (!fromBlueprint) return rest.get(kind, id);
    let config: unknown;
    try {
      config = (await ha.command<{ config?: unknown } | null>("automation/config", { entity_id: entityId }))?.config;
    } catch {
      return rest.get(kind, id);
    }
    if (!isObject(config)) return rest.get(kind, id);
    if (!fromBlueprint.has(entityId) && PLAIN_ID.test(id)) return config;

    const print = fingerprint(config);
    const kept = this.kept.get(id);
    if (kept?.print === print) return kept.config;
    const stored = await rest.get(kind, id);
    // Not kept if Apply changed things while this was being read.
    if (generation === this.deps.generation()) {
      if (stored === null) this.kept.delete(id);
      else this.kept.set(id, { print, config: stored });
    }
    return stored;
  }

  private fromBlueprint(home: object): Promise<Set<string> | null> {
    const hit = this.blueprints;
    if (hit && hit.home === home && this.deps.clock() - hit.at < this.deps.ttlMs) return hit.value;
    const value = this.readFromBlueprint().catch(() => null);
    this.blueprints = { at: this.deps.clock(), home, value };
    return value;
  }

  private async readFromBlueprint(): Promise<Set<string>> {
    const { ha } = this.deps;
    const list = await ha.command<unknown>("blueprint/list", { domain: "automation" });
    if (!isObject(list)) throw new Error("No blueprint list.");
    const found = await Promise.all(
      Object.keys(list).map(async (path) => {
        const related = await ha.command<unknown>("search/related", { item_type: "automation_blueprint", item_id: path });
        if (!isObject(related)) throw new Error("No related automations.");
        return Array.isArray(related.automation) ? (related.automation as string[]) : [];
      }),
    );
    return new Set(found.flat());
  }
}
