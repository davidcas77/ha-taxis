import { BLUEPRINT_PATH_RE, SCRIPT_PATHS } from "../../shared/blueprints.ts";
import { hasDeviceClasses } from "../../shared/device-classes.ts";
import { NEON_PLAN_ID } from "../../shared/floor-plan.ts";
import { DAY_KEYS, MAX_RANGES_PER_DAY } from "../../shared/periods.ts";
import { isAqaraH2Probe } from "./aqara-h2-probe.ts";
import { assertAutomationTracePayload } from "./trace-commands.ts";

// Minimal Home Assistant WebSocket client.
// https://developers.home-assistant.io/docs/api/websocket
//
// Protocol: the server sends auth_required, we answer with the token, it
// replies auth_ok or auth_invalid. After that every command carries an id and
// gets exactly one {type:"result", id, success, result | error} back.
//
// What may be sent is enforced here rather than by convention: command() sends
// only READ_COMMANDS; write() sends only WRITE_COMMANDS, and only the Apply step
// calls write(). A service is called only by act(), only when a user presses a
// control, and only one of CONTROL_SERVICES, on the entities it names (the
// control panel and "Go live"). Taxis never deletes a device or an
// entity (they are only updated); it deletes floors, areas, labels and categories
// only when you ask, through the change list. Registry edits are most of the writes. Besides
// those, Apply edits the contents of dashboards (lovelace/config/save) and, via
// the REST client in rest.ts (which has its own fixed allowlist), of
// automations, scripts and scenes, to replace a renamed entity id in them and
// to make a recipe's automation. The same REST client also creates the canonical helpers (a group or a
// min/max, through Home Assistant's config flows) and updates a group's members;
// the new helper is then placed with the registry edits below (its entity id,
// its area, and an area's temperature or humidity sensor).
//
// Recipes add four writes: blueprint/save, which is checked here (automation
// blueprints at taxis/<name>.yaml, plus the one script blueprint at
// taxis/announce.yaml, never anywhere else), and timer/create,
// timer/update and input_boolean/create, the calls Home Assistant's own Helpers
// page makes for a timer and a toggle. The recipe's automations go through the
// REST client. One read is added with them, blueprint/list, to see which Taxis
// blueprints are there and at what version. Area climate adds two more,
// schedule/create and schedule/update, the calls the same page makes for a
// schedule helper (checked here: a name, an optional icon, and the seven days'
// periods, nothing else); there is no schedule read, so the periods Taxis wrote
// are checked against the answer to the write.

export const READ_COMMANDS = new Set([
  "get_config",
  "get_states",
  "get_services",
  "device_automation/trigger/list",
  "config/floor_registry/list",
  "config/area_registry/list",
  "config/device_registry/list",
  "config/entity_registry/list",
  // The full registry entries of named entities, for their device classes, which
  // the list leaves out: {entity_ids: [...]}.
  "config/entity_registry/get_entries",
  "config/label_registry/list",
  "config/category_registry/list",
  // Where an entity is used, for renames: {item_type: "entity", item_id}.
  "search/related",
  // The blueprints of a domain, to see which Taxis blueprints exist and their
  // version: {domain: "automation"}.
  "blueprint/list",
  // Read-only substitution with fixed inputs for the known H2 router.
  "blueprint/substitute",
  // Dashboards other than the default one, and a dashboard's stored config.
  "lovelace/dashboards/list",
  "lovelace/config",
  // Whether a dashboard is stored ("storage") or written in YAML ("yaml"); with
  // no url_path, the default dashboard.
  "lovelace/info",
  // The integrations and helpers set up in Home Assistant and whether each works
  // (domain, title, state, reason, disabled_by); only those fields are kept
  // (server/model/hierarchy.ts). Never an entry's settings: the list has none.
  "config_entries/get",
  "repairs/list_issues",
  "trace/list",
  "trace/get",
  "neonplan3d/plans/list",
  "neonplan3d/building/get",
]);

export const MAX_CLASS_READ_IDS = 100;
const CLASS_READ_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;

/** An entity whose device class Taxis asks for. */
export const isClassReadId = (id: unknown): id is string =>
  typeof id === "string" && id.length <= 255 && CLASS_READ_ID.test(id) && hasDeviceClasses(id.split(".")[0]);

function assertEntriesRead(payload: Record<string, unknown>): void {
  const ids = payload.entity_ids;
  if (
    Reflect.ownKeys(payload).length !== 1 ||
    !Object.hasOwn(payload, "entity_ids") ||
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > MAX_CLASS_READ_IDS ||
    ![...ids].every(isClassReadId)
  )
    throw new Error(`Refusing to read entity registry entries without 1 to ${MAX_CLASS_READ_IDS} ids of entities that have a device class.`);
}

export function assertReadCommand(type: string, payload: Record<string, unknown> = {}): void {
  if (!READ_COMMANDS.has(type)) {
    throw new Error(`Refusing to send "${type}" to Home Assistant: it isn't a read.`);
  }
  if (type === "blueprint/substitute" && !isAqaraH2Probe(payload))
    throw new Error("Refusing to substitute a blueprint outside the fixed Aqara H2 router check.");
  if (type === "repairs/list_issues" && Object.keys(payload).length > 0) throw new Error("Refusing to send extra fields with the Home Assistant Repairs list.");
  if (type === "config/entity_registry/get_entries") assertEntriesRead(payload);
  if (type === "trace/list" || type === "trace/get") assertAutomationTracePayload(type, payload);
  if (type === "neonplan3d/plans/list" && Reflect.ownKeys(payload).length) throw new Error("Refusing to send extra fields with the NeonPlan plans list.");
  if (
    type === "neonplan3d/building/get" &&
    (Reflect.ownKeys(payload).length !== 1 || !Object.hasOwn(payload, "plan") || typeof payload.plan !== "string" || !NEON_PLAN_ID.test(payload.plan))
  )
    throw new Error("Refusing to read a NeonPlan building without a valid explicit plan ID.");
}

// Edits Apply can make: registry edits from the change list, and dashboard
// contents. Devices and entities are only ever updated, never removed. The
// deletes below are for floors, areas, labels and categories, and only reach here
// as a change the user queued and applied.
export const WRITE_COMMANDS = new Set([
  "config/floor_registry/create",
  "config/floor_registry/update",
  "config/floor_registry/delete",
  "config/area_registry/create",
  "config/area_registry/update",
  "config/area_registry/delete",
  "config/label_registry/create",
  "config/label_registry/update",
  "config/label_registry/delete",
  "config/category_registry/create",
  "config/category_registry/update",
  "config/category_registry/delete",
  "config/device_registry/update",
  "config/entity_registry/update",
  // Dashboard contents, only ever to replace a renamed entity id in them.
  "lovelace/config/save",
  // Recipes: a Taxis blueprint (path and domain are checked below), and the
  // helpers a recipe needs that Home Assistant offers only as these calls.
  "blueprint/save",
  "timer/create",
  "timer/update",
  "input_boolean/create",
  // Area climate's schedule helper: its comfort periods.
  "schedule/create",
  "schedule/update",
]);

const BLUEPRINT_SAVE_KEYS = new Set(["domain", "path", "yaml", "source_url", "allow_override"]);

// blueprint/save writes a file into Home Assistant's blueprints folder, so what
// it may write is fixed here: an automation blueprint at taxis/<name>.yaml, and
// the script blueprints at taxis/announce.yaml and taxis/goodbye.yaml (the only scripts Taxis makes).
function assertBlueprintSave(payload: Record<string, unknown>): void {
  const stray = Object.keys(payload).find((k) => !BLUEPRINT_SAVE_KEYS.has(k));
  if (stray) throw new Error(`Refusing to save a blueprint with "${stray.slice(0, 40)}": it isn't something Taxis sends.`);
  if (payload.domain !== "automation" && payload.domain !== "script") {
    throw new Error(
      `Refusing to save a blueprint for "${String(payload.domain).slice(0, 40)}": Taxis writes automation blueprints, and the announce and goodbye script blueprints.`,
    );
  }
  if (typeof payload.path !== "string" || !BLUEPRINT_PATH_RE.test(payload.path)) {
    throw new Error(`Refusing to save a blueprint at "${String(payload.path).slice(0, 80)}": Taxis writes only to taxis/<name>.yaml.`);
  }
  // A script blueprint is the announce or the goodbye one and nothing else; neither is an automation.
  if ((payload.domain === "script") !== SCRIPT_PATHS.includes(payload.path)) {
    throw new Error(
      `Refusing to save a ${String(payload.domain)} blueprint at "${payload.path.slice(0, 80)}": the only script blueprints Taxis writes are ${SCRIPT_PATHS.join(" and ")}.`,
    );
  }
  if (typeof payload.yaml !== "string" || payload.yaml.length === 0 || payload.yaml.length > 64 * 1024)
    throw new Error("Refusing to save a blueprint with no text or too much of it.");
}

const SCHEDULE_KEYS = new Set(["name", "icon", "schedule_id", ...DAY_KEYS]);
const SCHEDULE_TIME = /^([01]\d|2[0-3]):[0-5]\d:00$/;

// schedule/create and schedule/update: a name (and for an update the id of the
// schedule), an optional icon and the seven days, each a short list of from/to
// times. Nothing else rides along.
function assertScheduleWrite(type: string, payload: Record<string, unknown>): void {
  const stray = Object.keys(payload).find((k) => !SCHEDULE_KEYS.has(k));
  if (stray) throw new Error(`Refusing to send a schedule with "${stray.slice(0, 40)}": it isn't something Taxis sends.`);
  if (typeof payload.name !== "string" || payload.name.trim() === "" || payload.name.length > 255) throw new Error("Refusing to send a schedule with no name.");
  if (payload.icon !== undefined && (typeof payload.icon !== "string" || !/^[a-z0-9]+:[a-z0-9-]+$/.test(payload.icon)))
    throw new Error("Refusing to send a schedule with an icon that isn't one.");
  if (type === "schedule/update" ? typeof payload.schedule_id !== "string" || !/^[a-z0-9_]{1,80}$/.test(payload.schedule_id) : "schedule_id" in payload) {
    throw new Error(type === "schedule/update" ? "Refusing to update a schedule without saying which." : "Refusing to create a schedule with an id.");
  }
  for (const day of DAY_KEYS) {
    const ranges = payload[day];
    if (!Array.isArray(ranges) || ranges.length > MAX_RANGES_PER_DAY)
      throw new Error(`Refusing to send a schedule whose ${day} isn't a short list of periods.`);
    for (const r of ranges as unknown[]) {
      const keys = r && typeof r === "object" ? Object.keys(r) : [];
      const { from, to } = (r ?? {}) as { from?: unknown; to?: unknown };
      const ok = keys.length === 2 && typeof from === "string" && typeof to === "string" && SCHEDULE_TIME.test(from) && SCHEDULE_TIME.test(to) && from < to;
      if (!ok) throw new Error(`Refusing to send a schedule with a period on ${day} that isn't from/to times.`);
    }
  }
}

export function assertWriteCommand(type: string, payload: Record<string, unknown> = {}): void {
  if (!WRITE_COMMANDS.has(type)) {
    throw new Error(`Refusing to send "${type}" to Home Assistant: Taxis doesn't make that change.`);
  }
  if (type === "blueprint/save") assertBlueprintSave(payload);
  if (type === "schedule/create" || type === "schedule/update") assertScheduleWrite(type, payload);
}

// What a control may do: "domain.service" -> the service_data it takes, with a
// check per key. Nothing that isn't listed is sent.
type ControlData = { required?: boolean; check: (value: unknown) => boolean };
const need = (check: ControlData["check"]): ControlData => ({ required: true, check });
const whole = (min: number, max: number) => (value: unknown) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const within = (min: number, max: number) => (value: unknown) => Number.isFinite(value) && (value as number) >= min && (value as number) <= max;
const HVAC_MODES = new Set<unknown>(["off", "heat", "cool", "heat_cool", "auto", "dry", "fan_only"]);
const plain = (...names: string[]) => Object.fromEntries(names.map((name) => [name, {}]));
export const CONTROL_SERVICES: Readonly<Record<string, Readonly<Record<string, ControlData>>>> = {
  ...plain("light.turn_off", "switch.turn_on", "switch.turn_off", "input_boolean.turn_on", "input_boolean.turn_off"),
  ...plain("humidifier.turn_on", "humidifier.turn_off", "fan.turn_on", "fan.turn_off"),
  ...plain("cover.open_cover", "cover.close_cover", "cover.stop_cover", "lock.lock", "lock.unlock", "valve.open_valve", "valve.close_valve"),
  ...plain("media_player.turn_on", "media_player.turn_off", "media_player.media_play_pause"),
  ...plain("media_player.media_next_track", "media_player.media_previous_track"),
  ...plain("vacuum.start", "vacuum.pause", "vacuum.return_to_base", "scene.turn_on", "script.turn_on", "input_button.press", "automation.turn_on"),
  "automation.turn_off": { stop_actions: need((value) => value === true) },
  "light.turn_on": { brightness_pct: { check: whole(1, 100) }, color_temp_kelvin: { check: whole(1000, 10000) } },
  "fan.set_percentage": { percentage: need(whole(0, 100)) },
  "cover.set_cover_position": { position: need(whole(0, 100)) },
  "climate.set_temperature": { temperature: need(within(-50, 150)) },
  "climate.set_hvac_mode": { hvac_mode: need((value) => HVAC_MODES.has(value)) },
  "media_player.volume_set": { volume_level: need(within(0, 1)) },
};

export type ControlAction = { domain: string; service: string; entityIds: string[]; data?: Record<string, unknown> };

const MAX_CONTROL_ENTITIES = 100;
const CONTROL_KEYS = new Set(["domain", "service", "entityIds", "data"]);

// A control names its entities one by one: never an area, device, floor or label.
export function assertControlAction(action: ControlAction): void {
  const stray = Object.keys(action).find((k) => !CONTROL_KEYS.has(k));
  if (stray) throw new Error(`Refusing to call a service with "${stray.slice(0, 40)}": it isn't something Taxis sends.`);
  const { domain, service, entityIds, data = {} } = action;
  const name = `${String(domain)}.${String(service)}`;
  if (!Object.hasOwn(CONTROL_SERVICES, name)) throw new Error(`Refusing to call "${name.slice(0, 80)}": it isn't one of Taxis's controls.`);
  const own = new RegExp(`^${domain}\\.[a-z0-9_]+$`);
  if (
    !Array.isArray(entityIds) ||
    entityIds.length === 0 ||
    entityIds.length > MAX_CONTROL_ENTITIES ||
    !entityIds.every((id) => typeof id === "string" && own.test(id))
  )
    throw new Error(`Refusing to call "${name}": it needs 1 to ${MAX_CONTROL_ENTITIES} ${domain} entity ids.`);
  const allowed = CONTROL_SERVICES[name];
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(`Refusing to call "${name}" with data that isn't readable.`);
  for (const [key, value] of Object.entries(data))
    if (!Object.hasOwn(allowed, key) || !allowed[key].check(value)) throw new Error(`Refusing to call "${name}" with that "${key.slice(0, 40)}".`);
  const missing = Object.keys(allowed).find((key) => allowed[key].required && !Object.hasOwn(data, key));
  if (missing) throw new Error(`Refusing to call "${name}" without "${missing}".`);
}

// Subscriptions have their own list: they keep sending until they are ended, so
// they go through subscribe(), never command(). Only the live states use it.
export const SUBSCRIBE_COMMANDS = new Set(["subscribe_entities"]);
const SUBSCRIBED_ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;

export function assertSubscribeCommand(type: string, payload: Record<string, unknown> = {}): void {
  if (!SUBSCRIBE_COMMANDS.has(type)) throw new Error(`Refusing to subscribe to "${type}" on Home Assistant: it isn't a subscription Taxis makes.`);
  const ids = payload.entity_ids;
  if (
    Reflect.ownKeys(payload).some((k) => k !== "entity_ids") ||
    (ids !== undefined && (!Array.isArray(ids) || !ids.every((id) => typeof id === "string" && SUBSCRIBED_ENTITY_ID.test(id))))
  )
    throw new Error(`Refusing to send "${type}" with anything but a list of entity ids.`);
}

/** Home Assistant can't be reached, or stopped answering. */
export class Unreachable extends Error {}

/** A service still running when the wait ran out. */
export class SlowService extends Error {
  constructor(service: string) {
    super(`${service} is taking long. It may still happen.`);
  }
}

// The subset of the WebSocket API this client uses, so tests can pass a fake.
export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
}
export type SocketFactory = (url: string) => SocketLike;

type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type Incoming = {
  type?: string;
  id?: number;
  success?: boolean;
  result?: unknown;
  error?: { code?: string; message?: string };
  message?: string;
  event?: unknown;
};

type Subscription = { onEvent: (event: unknown) => void; onClose: () => void };

// One physical connection. Commands are tracked per connection, so a late
// close event from an old socket can never fail commands sent on a new one.
type Connection = {
  socket: SocketLike;
  ready: Promise<void>;
  authed: boolean;
  pending: Map<number, Pending>;
  subs: Map<number, Subscription>;
};

const OPEN = 1;

// Host only, for messages: never the full URL.
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "the configured address";
  }
}
// Home Assistant counts failed WebSocket logins towards its IP ban. After a
// rejected token, don't try again for a while.
const AUTH_RETRY_MS = 60_000;

export class HaSocket {
  private conn: Connection | null = null;
  private nextId = 1;
  private authFailure: { at: number; error: Error } | null = null;

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly factory: SocketFactory = (u) => new WebSocket(u) as unknown as SocketLike,
    private readonly timeoutMs = 20_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Connects and authenticates once; reconnects lazily after a drop. */
  connect(): Promise<void> {
    if (this.conn && (this.conn.socket.readyState === OPEN || !this.conn.authed)) return this.conn.ready;
    if (this.authFailure && this.now() - this.authFailure.at < AUTH_RETRY_MS) {
      return Promise.reject(this.authFailure.error);
    }
    let socket: SocketLike;
    try {
      socket = this.factory(this.url);
    } catch (e) {
      return Promise.reject(new Unreachable(`Could not open a connection to Home Assistant: ${(e as Error).message}`));
    }
    this.conn = this.open(socket);
    return this.conn.ready;
  }

  private open(socket: SocketLike): Connection {
    const conn: Connection = { socket, ready: Promise.resolve(), authed: false, pending: new Map(), subs: new Map() };
    conn.ready = new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        this.forget(conn);
        reject(err);
      };
      const timer = setTimeout(() => {
        fail(new Unreachable(`Home Assistant did not answer within ${this.timeoutMs / 1000}s.`));
        socket.close();
      }, this.timeoutMs);

      socket.onmessage = (ev) => {
        let msg: Incoming;
        try {
          msg = JSON.parse(String(ev.data)) as Incoming;
        } catch {
          return;
        }
        if (msg.type === "auth_required") {
          socket.send(JSON.stringify({ type: "auth", access_token: this.token }));
        } else if (msg.type === "auth_ok") {
          clearTimeout(timer);
          conn.authed = true;
          this.authFailure = null;
          settled = true;
          resolve();
        } else if (msg.type === "auth_invalid") {
          clearTimeout(timer);
          const err = new Error(`Home Assistant rejected the token (${msg.message ?? "auth_invalid"}).`);
          this.authFailure = { at: this.now(), error: err };
          fail(err);
          socket.close();
        } else if (msg.type === "event" && typeof msg.id === "number") {
          conn.subs.get(msg.id)?.onEvent(msg.event);
        } else if (msg.type === "result" && typeof msg.id === "number") {
          const p = conn.pending.get(msg.id);
          if (!p) return;
          conn.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.success) p.resolve(msg.result);
          else p.reject(Object.assign(new Error(msg.error?.message ?? "Home Assistant returned an error."), { code: msg.error?.code }));
        }
      };
      socket.onerror = () => {
        clearTimeout(timer);
        fail(new Unreachable(`The connection to Home Assistant at ${hostOf(this.url)} failed.`));
      };
      socket.onclose = () => {
        clearTimeout(timer);
        fail(new Unreachable("Home Assistant closed the connection before it was ready."));
        this.forget(conn);
        this.dropSubscriptions(conn);
        for (const p of conn.pending.values()) {
          clearTimeout(p.timer);
          // `sent`: what was asked may still happen.
          p.reject(Object.assign(new Unreachable("The connection to Home Assistant closed."), { sent: true }));
        }
        conn.pending.clear();
      };
    });
    // A failed handshake is reported to whoever awaits it; don't also raise it
    // as an unhandled rejection.
    conn.ready.catch(() => {});
    return conn;
  }

  private dropSubscriptions(conn: Connection) {
    // A subscription still waiting for its result fails through subscribe() instead.
    const dropped = [...conn.subs].filter(([id]) => !conn.pending.has(id));
    conn.subs.clear();
    for (const [, s] of dropped) s.onClose();
  }

  private forget(conn: Connection) {
    if (this.conn === conn) this.conn = null;
  }

  /** Sends one read command and resolves with its result. */
  async command<T>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
    assertReadCommand(type, payload);
    return this.send<T>(type, payload);
  }

  /** Sends one registry edit. Only the Apply step calls this. */
  async write<T>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
    assertWriteCommand(type, payload);
    return this.send<T>(type, payload);
  }

  /**
   * Calls one of CONTROL_SERVICES. Only for a control the user pressed. Home
   * Assistant answers when the service has finished, so a late answer rejects
   * with SlowService and leaves the connection open.
   */
  async act(action: ControlAction): Promise<void> {
    assertControlAction(action);
    const { domain, service, entityIds, data } = action;
    await this.send("call_service", { domain, service, target: { entity_id: [...entityIds] }, ...(data ? { service_data: { ...data } } : {}) });
  }

  /**
   * Starts one subscription and resolves with what ends it. Events may arrive
   * before this resolves. onClose is called once if the connection drops.
   */
  async subscribe(type: string, payload: Record<string, unknown>, onEvent: (event: unknown) => void, onClose: () => void): Promise<() => void> {
    assertSubscribeCommand(type, payload);
    let conn: Connection | undefined;
    let id = 0;
    try {
      await this.send(type, payload, (c, sent) => {
        conn = c;
        id = sent;
        c.subs.set(sent, { onEvent, onClose });
      });
    } catch (e) {
      conn?.subs.delete(id);
      throw e;
    }
    return () => {
      if (!conn?.subs.delete(id) || conn.socket.readyState !== OPEN) return;
      conn.socket.send(JSON.stringify({ id: this.nextId++, type: "unsubscribe_events", subscription: id }));
    };
  }

  private async send<T>(type: string, payload: Record<string, unknown>, sending?: (conn: Connection, id: number) => void): Promise<T> {
    await this.connect();
    const conn = this.conn;
    if (!conn || conn.socket.readyState !== OPEN) throw new Unreachable("The connection to Home Assistant closed.");
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        conn.pending.delete(id);
        // A slow service is not a dead connection: don't cut everything else.
        if (type === "call_service") return reject(new SlowService(`${payload.domain}.${payload.service}`));
        conn.subs.delete(id);
        reject(new Unreachable(`Home Assistant did not answer "${type}" within ${this.timeoutMs / 1000}s.`));
        // A connection that stops answering may be half-open: drop it so the
        // next request starts a fresh one instead of waiting again.
        this.forget(conn);
        conn.socket.close();
        // A half-open socket may take long to report the close.
        this.dropSubscriptions(conn);
      }, this.timeoutMs);
      conn.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      sending?.(conn, id);
      conn.socket.send(JSON.stringify({ ...payload, id, type }));
    });
  }

  close(): void {
    this.conn?.socket.close();
  }
}
