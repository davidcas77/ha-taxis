import { describe, expect, it } from "vitest";
import { aqaraH2Probe } from "./aqara-h2-probe.ts";

import {
  assertControlAction,
  assertReadCommand,
  assertWriteCommand,
  HaSocket,
  READ_COMMANDS,
  WRITE_COMMANDS,
  type ControlAction,
  type SocketLike,
} from "./socket.ts";

// A fake Home Assistant on the other end of the socket. `answer` decides how it
// replies to each command; everything sent is recorded.
function fakeHa(opts: { token?: string; answer?: (msg: { id: number; type: string }) => unknown } = {}) {
  const sent: Record<string, unknown>[] = [];
  let opened = 0;
  const factory = () => {
    opened += 1;
    const sock: SocketLike = {
      readyState: 1,
      send(data) {
        const msg = JSON.parse(data) as Record<string, unknown>;
        sent.push(msg);
        queueMicrotask(() => {
          if (msg.type === "auth") {
            const ok = msg.access_token === (opts.token ?? "good");
            sock.onmessage?.({ data: JSON.stringify(ok ? { type: "auth_ok" } : { type: "auth_invalid", message: "Invalid access token" }) });
            if (!ok) sock.onclose?.({});
            return;
          }
          const reply = opts.answer?.(msg as { id: number; type: string }) ?? { type: "result", id: msg.id, success: true, result: [] };
          sock.onmessage?.({ data: JSON.stringify(reply) });
        });
      },
      close() {
        this.readyState = 3;
        this.onclose?.({});
      },
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
    };
    queueMicrotask(() => sock.onmessage?.({ data: JSON.stringify({ type: "auth_required" }) }));
    return sock;
  };
  return { factory, sent, opened: () => opened };
}

const blueprint = (over: Record<string, unknown> = {}) => ({
  domain: "automation",
  path: "taxis/occupancy.yaml",
  yaml: "blueprint: {}\n",
  allow_override: true,
  ...over,
});

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const week = (over: Record<string, unknown> = {}) => ({
  ...Object.fromEntries(DAYS.map((d) => [d, []])),
  monday: [{ from: "06:30:00", to: "08:30:00" }],
  ...over,
});
const schedule = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ name: "Living room climate", ...week(), ...over });
const scheduleUpdate = (over: Record<string, unknown> = {}): Record<string, unknown> => schedule({ schedule_id: "living_room_climate", ...over });
const payloadFor = (t: string) =>
  t === "blueprint/save" ? blueprint() : t === "schedule/create" ? schedule() : t === "schedule/update" ? scheduleUpdate() : {};

describe("read-only guard", () => {
  it("allows only registry and state reads", () => {
    const automation = { domain: "automation", item_id: "fixture_automation" };
    const restrictedReads = new Map<string, Record<string, unknown>>([
      ["blueprint/substitute", aqaraH2Probe()],
      ["config/entity_registry/get_entries", { entity_ids: ["sensor.fixture"] }],
      ["trace/list", automation],
      ["trace/get", { ...automation, run_id: "a".repeat(32) }],
      ["neonplan3d/building/get", { plan: "main" }],
      ["config/entity_registry/get_entries", { entity_ids: ["cover.study_blind"] }],
    ]);
    for (const t of READ_COMMANDS) expect(() => assertReadCommand(t, restrictedReads.get(t) ?? {}), t).not.toThrow();
    for (const t of ["call_service", "config/area_registry/create", "config/entity_registry/update", "config/device_registry/remove_config_entry"]) {
      expect(() => assertReadCommand(t)).toThrow(/isn.t a read/);
    }
  });

  it("allows blueprint substitution only for the exact read-only Aqara H2 probe", async () => {
    const fake = fakeHa();
    const client = new HaSocket("ws://fixture", "good", fake.factory);
    const probe = aqaraH2Probe();
    for (const input of [
      {},
      { ...probe, domain: "script" },
      { ...probe, path: "other/path.yaml" },
      { ...probe, input: { ...probe.input, button1_entity: "event.real_switch_1" } },
      { ...probe, input: { ...probe.input, b1_single: [{ action: "light.turn_on" }] } },
    ]) {
      await expect(client.command("blueprint/substitute", input)).rejects.toThrow(/fixed Aqara H2/);
    }
    expect(fake.sent).toEqual([]);
    await expect(client.command("blueprint/substitute", probe)).resolves.toEqual([]);
    expect(fake.sent.at(-1)).toMatchObject({ type: "blueprint/substitute", ...probe });
    expect(WRITE_COMMANDS.has("blueprint/substitute")).toBe(false);
    client.close();
  });

  it("reads full registry entries only for named entities of a domain with device classes", () => {
    const read = (payload: Record<string, unknown>) => () => assertReadCommand("config/entity_registry/get_entries", payload);
    const hundred = Array.from({ length: 100 }, (_, i) => `sensor.s${i}`);
    expect(read({ entity_ids: ["binary_sensor.a", "cover.b_2", "sensor.c", "switch.d"] })).not.toThrow();
    expect(read({ entity_ids: hundred })).not.toThrow();
    for (const payload of [
      {},
      { entity_ids: [] },
      { entity_ids: "sensor.a" },
      { entity_ids: [...hundred, "sensor.one_more"] },
      { entity_ids: ["sensor.a"], extra: true },
      { entity_ids: ["light.a"] },
      { entity_ids: ["sensor.A"] },
      { entity_ids: ["sensor.a.b"] },
      { entity_ids: ["sensor"] },
      { entity_ids: [`sensor.${"a".repeat(249)}`] },
      { entity_ids: [null] },
      { entity_ids: ["lock.front"] },
      { entity_ids: ["cover.a", "light.a"] },
      { entity_ids: [1] },
      { entity_ids: ["sensor.a", , "sensor.b"] },
    ])
      expect(read(payload), JSON.stringify(payload).slice(0, 80)).toThrow(/Refusing to read entity registry entries/);
  });

  it("reads the list of integrations, and no other command for config entries", () => {
    expect(READ_COMMANDS.has("config_entries/get")).toBe(true);
    for (const t of [
      "config_entries/delete",
      "config_entries/disable",
      "config_entries/update",
      "config_entries/reload",
      "config_entries/flow/progress",
      "config_entries/subentries/list",
    ]) {
      expect(READ_COMMANDS.has(t), t).toBe(false);
      expect(() => assertReadCommand(t), t).toThrow(/isn.t a read/);
      expect(WRITE_COMMANDS.has(t), t).toBe(false);
    }
  });

  it("write() sends only registry edits: no services, no removing devices or entities", async () => {
    const ha = fakeHa();
    const client = new HaSocket("ws://x", "good", ha.factory);
    for (const t of ["call_service", "config/entity_registry/remove", "config/device_registry/remove_config_entry", "get_states"]) {
      await expect(client.write(t, {})).rejects.toThrow(/doesn't make that change/);
    }
    expect(ha.opened()).toBe(0);
    for (const t of WRITE_COMMANDS) expect(() => assertWriteCommand(t, payloadFor(t))).not.toThrow();
  });

  it("never deletes a device or an entity: deletes are only for floors, areas, labels and categories", () => {
    const removals = [...WRITE_COMMANDS].filter((t) => /(^|\/)(delete|remove)/.test(t));
    expect(removals.sort()).toEqual([
      "config/area_registry/delete",
      "config/category_registry/delete",
      "config/floor_registry/delete",
      "config/label_registry/delete",
    ]);
    // A device or entity registry command may only update.
    const registry = [...WRITE_COMMANDS].filter((t) => t.startsWith("config/device_registry/") || t.startsWith("config/entity_registry/"));
    expect(registry.sort()).toEqual(["config/device_registry/update", "config/entity_registry/update"]);
    // The usual names for taking a device or entity out of Home Assistant stay refused.
    for (const t of [
      "config/device_registry/remove_config_entry",
      "config/device_registry/delete",
      "config/device_registry/remove",
      "config/entity_registry/remove",
      "config/entity_registry/delete",
      "config/entity_registry/remove_orphaned",
      "config_entries/delete",
      "call_service",
    ]) {
      expect(WRITE_COMMANDS.has(t), t).toBe(false);
      expect(() => assertWriteCommand(t), t).toThrow(/doesn't make that change/);
    }
  });

  it("allows the recipe writes and read-only blueprint commands, and no other timer, helper or blueprint command", () => {
    for (const t of ["blueprint/save", "timer/create", "timer/update", "input_boolean/create", "schedule/create", "schedule/update"])
      expect(WRITE_COMMANDS.has(t), t).toBe(true);
    expect(READ_COMMANDS.has("blueprint/list")).toBe(true);
    // The writes and reads recipes add are exactly these, and nothing next to them.
    for (const t of [
      "blueprint/delete",
      "blueprint/import",
      "timer/delete",
      "timer/start",
      "timer/list",
      "input_boolean/delete",
      "input_boolean/update",
      "input_number/create",
      "input_select/create",
      "input_datetime/create",
      "schedule/delete",
      "schedule/list",
      "counter/create",
    ]) {
      expect(WRITE_COMMANDS.has(t), t).toBe(false);
      expect(READ_COMMANDS.has(t), t).toBe(false);
      expect(() => assertWriteCommand(t)).toThrow(/doesn't make that change/);
    }
  });

  it("saves a blueprint for the automation domain at taxis/<name>.yaml, and for the script domain at taxis/announce.yaml only", () => {
    expect(() => assertWriteCommand("blueprint/save", blueprint())).not.toThrow();
    expect(() => assertWriteCommand("blueprint/save", blueprint({ source_url: "https://example.test/x.yaml", allow_override: false }))).not.toThrow();
    for (const domain of ["template", "Automation", "Script", "scene", "", undefined, null, ["automation"], ["script"]]) {
      expect(() => assertWriteCommand("blueprint/save", blueprint({ domain })), String(domain)).toThrow(
        /automation blueprints, and the announce and goodbye script blueprints/,
      );
    }
    // The two script blueprints, and nowhere else.
    expect(() => assertWriteCommand("blueprint/save", blueprint({ domain: "script", path: "taxis/announce.yaml" }))).not.toThrow();
    expect(() => assertWriteCommand("blueprint/save", blueprint({ domain: "script", path: "taxis/goodbye.yaml" }))).not.toThrow();
    for (const path of ["taxis/occupancy.yaml", "taxis/announce2.yaml", "taxis/other.yaml", "taxis/a.yaml", "taxis/leak_alert.yaml"]) {
      expect(() => assertWriteCommand("blueprint/save", blueprint({ domain: "script", path })), path).toThrow(
        /the only script blueprints Taxis writes are taxis\/announce\.yaml and taxis\/goodbye\.yaml/,
      );
    }
    // ...and neither is an automation blueprint.
    expect(() => assertWriteCommand("blueprint/save", blueprint({ domain: "automation", path: "taxis/announce.yaml" }))).toThrow(/the only script blueprints/);
    expect(() => assertWriteCommand("blueprint/save", blueprint({ domain: "automation", path: "taxis/goodbye.yaml" }))).toThrow(/the only script blueprints/);
    expect(() => assertWriteCommand("blueprint/save", blueprint({ domain: "script", path: "taxis/../announce.yaml" }))).toThrow(/only to taxis/);
    expect(() => assertWriteCommand("blueprint/save", blueprint({ domain: "script", path: "other/announce.yaml" }))).toThrow(/only to taxis/);
    const paths = [
      "other/x.yaml",
      "x.yaml",
      "taxis/x.yml",
      "taxis/X.yaml",
      "taxis/sub/x.yaml",
      "taxis/../x.yaml",
      "../taxis/x.yaml",
      "/taxis/x.yaml",
      "taxis/x.yaml/",
      "taxis/x.yaml\n",
      "taxis/ x.yaml",
      "taxis\\x.yaml",
      "homeassistant/motion_light.yaml",
      "",
      undefined,
      null,
      42,
    ];
    for (const path of paths) expect(() => assertWriteCommand("blueprint/save", blueprint({ path })), String(path)).toThrow(/only to taxis/);
    // No text, or far too much of it.
    expect(() => assertWriteCommand("blueprint/save", blueprint({ yaml: "" }))).toThrow(/no text or too much/);
    expect(() => assertWriteCommand("blueprint/save", blueprint({ yaml: undefined }))).toThrow(/no text or too much/);
    expect(() => assertWriteCommand("blueprint/save", blueprint({ yaml: "x".repeat(64 * 1024 + 1) }))).toThrow(/no text or too much/);
    // Nothing else rides along, and it needs a payload at all.
    expect(() => assertWriteCommand("blueprint/save", blueprint({ extra: 1 }))).toThrow(/isn't something Taxis sends/);
    expect(() => assertWriteCommand("blueprint/save")).toThrow(/automation blueprints, and the announce and goodbye script blueprints/);
  });

  it("write() checks a blueprint's payload before anything is sent", async () => {
    const ha = fakeHa();
    const client = new HaSocket("ws://x", "good", ha.factory);
    await expect(client.write("blueprint/save", blueprint({ domain: "scene" }))).rejects.toThrow(
      /automation blueprints, and the announce and goodbye script blueprints/,
    );
    await expect(client.write("blueprint/save", blueprint({ domain: "script" }))).rejects.toThrow(/only script blueprints/);
    await expect(client.write("blueprint/save", blueprint({ path: "taxis/../../x.yaml" }))).rejects.toThrow(/only to taxis/);
    expect(ha.opened()).toBe(0);
    await client.write("blueprint/save", blueprint());
    expect(ha.sent.at(-1)).toMatchObject({ type: "blueprint/save", domain: "automation", path: "taxis/occupancy.yaml", allow_override: true });
  });

  it("makes and updates a schedule with a name, an optional icon and seven days of from/to times, and nothing else", () => {
    expect(() => assertWriteCommand("schedule/create", schedule())).not.toThrow();
    expect(() => assertWriteCommand("schedule/create", schedule({ icon: "mdi:radiator" }))).not.toThrow();
    expect(() => assertWriteCommand("schedule/update", scheduleUpdate())).not.toThrow();
    // Several periods in a day, touching ones too.
    expect(() =>
      assertWriteCommand(
        "schedule/create",
        schedule({
          friday: [
            { from: "06:30:00", to: "08:30:00" },
            { from: "17:00:00", to: "23:59:00" },
          ],
        }),
      ),
    ).not.toThrow();

    // An id belongs to an update, never a creation; an update needs one.
    expect(() => assertWriteCommand("schedule/create", scheduleUpdate())).toThrow(/with an id/);
    const { schedule_id: _id, ...noId } = scheduleUpdate();
    expect(() => assertWriteCommand("schedule/update", noId)).toThrow(/without saying which/);
    expect(() => assertWriteCommand("schedule/update", scheduleUpdate({ schedule_id: "../x" }))).toThrow(/without saying which/);

    // The name and the icon.
    for (const name of ["", "  ", undefined, 5, "x".repeat(256)])
      expect(() => assertWriteCommand("schedule/create", schedule({ name })), String(name)).toThrow(/no name/);
    for (const icon of ["radiator", "MDI:x", 5, ""]) expect(() => assertWriteCommand("schedule/create", schedule({ icon })), String(icon)).toThrow(/icon/);

    // Nothing else rides along: not in the payload, not in a period.
    expect(() => assertWriteCommand("schedule/create", schedule({ extra: 1 }))).toThrow(/isn't something Taxis sends/);
    expect(() => assertWriteCommand("schedule/create", schedule({ monday: [{ from: "06:30:00", to: "08:30:00", data: { x: 1 } }] }))).toThrow(/from\/to times/);

    // All seven days, each a short list of well-formed periods that end after they start.
    const { sunday: _sunday, ...short } = schedule();
    expect(() => assertWriteCommand("schedule/create", short)).toThrow(/sunday/);
    expect(() => assertWriteCommand("schedule/create", schedule({ sunday: "none" }))).toThrow(/sunday/);
    expect(() => assertWriteCommand("schedule/create", schedule({ sunday: Array.from({ length: 9 }, () => ({ from: "01:00:00", to: "02:00:00" })) }))).toThrow(
      /short list/,
    );
    for (const bad of [
      { from: "6:30:00", to: "08:30:00" },
      { from: "06:30", to: "08:30" },
      { from: "06:30:00", to: "24:00:00" },
      { from: "08:30:00", to: "06:30:00" },
      { from: "08:30:00", to: "08:30:00" },
      { from: "08:30:30", to: "09:30:00" },
      { from: 1, to: 2 },
      null,
      "06:30-08:30",
    ]) {
      expect(() => assertWriteCommand("schedule/create", schedule({ tuesday: [bad] })), JSON.stringify(bad)).toThrow(/from\/to times/);
    }
  });

  it("write() checks a schedule's payload before anything is sent", async () => {
    const ha = fakeHa();
    const client = new HaSocket("ws://x", "good", ha.factory);
    await expect(client.write("schedule/create", schedule({ extra: 1 }))).rejects.toThrow(/isn't something Taxis sends/);
    await expect(client.write("schedule/update", schedule())).rejects.toThrow(/without saying which/);
    expect(ha.opened()).toBe(0);
    await client.write("schedule/create", schedule());
    expect(ha.sent.at(-1)).toMatchObject({ type: "schedule/create", name: "Living room climate" });
  });

  it("refuses a write command before anything is sent", async () => {
    const ha = fakeHa();
    const client = new HaSocket("ws://x", "good", ha.factory);
    await expect(client.command("call_service", { domain: "light" })).rejects.toThrow(/isn.t a read/);
    expect(ha.opened()).toBe(0);
  });
});

describe("HaSocket", () => {
  it("authenticates with the token, then sends commands with increasing ids", async () => {
    const ha = fakeHa({
      answer: (m) => ({ type: "result", id: m.id, success: true, result: { echo: m.type } }),
    });
    const client = new HaSocket("ws://x", "good", ha.factory);
    const [a, b] = await Promise.all([client.command("get_config"), client.command("get_states")]);
    expect(a).toEqual({ echo: "get_config" });
    expect(b).toEqual({ echo: "get_states" });
    expect(ha.sent[0]).toEqual({ type: "auth", access_token: "good" });
    expect(ha.sent.slice(1).map((m) => m.id)).toEqual([1, 2]);
    expect(ha.opened()).toBe(1);
  });

  it("rejects with a clear message when the token is wrong", async () => {
    const ha = fakeHa();
    const client = new HaSocket("ws://x", "bad", ha.factory);
    await expect(client.command("get_config")).rejects.toThrow(/rejected the token/);
  });

  it("surfaces Home Assistant's error message", async () => {
    const ha = fakeHa({ answer: (m) => ({ type: "result", id: m.id, success: false, error: { code: "unknown_command", message: "Unknown command." } }) });
    const client = new HaSocket("ws://x", "good", ha.factory);
    await expect(client.command("get_config")).rejects.toThrow("Unknown command.");
  });

  it("times out a command Home Assistant never answers", async () => {
    const ha = fakeHa({ answer: () => ({ type: "event" }) });
    const client = new HaSocket("ws://x", "good", ha.factory, 50);
    await expect(client.command("get_states")).rejects.toThrow(/did not answer "get_states"/);
  });

  it("keeps the connection when a service is slow, and ignores its late answer", async () => {
    let late = 0;
    let answerLate = () => {};
    const ha = fakeHa();
    const factory = () => {
      const sock = ha.factory();
      const send = sock.send.bind(sock);
      sock.send = (data) => {
        const msg = JSON.parse(data) as { id: number; type: string };
        if (msg.type !== "call_service") return send(data);
        late = msg.id;
        answerLate = () => sock.onmessage?.({ data: JSON.stringify({ type: "result", id: late, success: true, result: {} }) });
      };
      return sock;
    };
    const client = new HaSocket("ws://x", "good", factory, 50);
    await expect(client.act({ domain: "light", service: "turn_on", entityIds: ["light.a"] })).rejects.toThrow(
      "light.turn_on is taking long. It may still happen.",
    );
    answerLate();
    await expect(client.command("get_states")).resolves.toEqual([]);
    expect(ha.opened()).toBe(1);
  });

  it("a late close from an old socket doesn't fail commands on the new one", async () => {
    // Socket 1 never finishes the handshake; its close arrives after socket 2 is up.
    const sockets: SocketLike[] = [];
    const factory = () => {
      const index = sockets.length;
      const sock: SocketLike = {
        readyState: 1,
        send(data) {
          const msg = JSON.parse(data) as { type: string; id: number };
          if (index === 0) return; // the slow, stuck connection
          if (msg.type === "auth") {
            queueMicrotask(() => sock.onmessage?.({ data: JSON.stringify({ type: "auth_ok" }) }));
          } else {
            // Answer only after socket 1's late close (30 ms) has arrived.
            setTimeout(() => sock.onmessage?.({ data: JSON.stringify({ type: "result", id: msg.id, success: true, result: "ok" }) }), 50);
          }
        },
        close() {
          // closing is acknowledged later, as a real socket does
          this.readyState = 3;
          setTimeout(() => sock.onclose?.({}), 30);
        },
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
      };
      sockets.push(sock);
      queueMicrotask(() => sock.onmessage?.({ data: JSON.stringify({ type: "auth_required" }) }));
      return sock;
    };
    const client = new HaSocket("ws://x", "good", factory, 100);
    await expect(client.command("get_config")).rejects.toThrow(/did not answer within/);
    // Socket 1's close is still in flight when the next request opens socket 2.
    const result = client.command("get_states");
    await expect(result).resolves.toBe("ok");
    await new Promise((r) => setTimeout(r, 80));
    expect(sockets).toHaveLength(2);
  });

  it("drops a connection that stops answering, so the next request starts fresh", async () => {
    let calls = 0;
    const ha = fakeHa({
      answer: (m) => {
        calls += 1;
        return calls === 1 ? { type: "event" } : { type: "result", id: m.id, success: true, result: "fresh" };
      },
    });
    const client = new HaSocket("ws://x", "good", ha.factory, 50);
    await expect(client.command("get_states")).rejects.toThrow(/did not answer/);
    await expect(client.command("get_states")).resolves.toBe("fresh");
    expect(ha.opened()).toBe(2);
  });

  it("doesn't retry a rejected token right away, to stay clear of Home Assistant's IP ban", async () => {
    let now = 1_000_000;
    const ha = fakeHa();
    const client = new HaSocket("ws://x", "bad", ha.factory, 20_000, () => now);
    await expect(client.command("get_config")).rejects.toThrow(/rejected the token/);
    await expect(client.command("get_config")).rejects.toThrow(/rejected the token/);
    expect(ha.opened()).toBe(1);
    now += 61_000;
    await expect(client.command("get_config")).rejects.toThrow(/rejected the token/);
    expect(ha.opened()).toBe(2);
  });

  it("reconnects after the connection drops", async () => {
    const ha = fakeHa();
    const client = new HaSocket("ws://x", "good", ha.factory);
    await client.command("get_config");
    client.close();
    await client.command("get_config");
    expect(ha.opened()).toBe(2);
  });
});

describe("allowlists for renames", () => {
  it("reads: where an entity is used, and dashboards; never a dashboard save", () => {
    for (const t of ["search/related", "lovelace/dashboards/list", "lovelace/config", "lovelace/info"]) expect(() => assertReadCommand(t)).not.toThrow();
    for (const t of ["lovelace/config/save", "lovelace/config/delete", "lovelace/dashboards/create", "lovelace/dashboards/delete", "call_service"]) {
      expect(() => assertReadCommand(t)).toThrow(/isn.t a read/);
    }
  });

  it("writes: a dashboard's contents can be saved, never deleted or created; services are never called", async () => {
    expect(() => assertWriteCommand("lovelace/config/save")).not.toThrow();
    const ha = fakeHa();
    const client = new HaSocket("ws://x", "good", ha.factory);
    for (const t of [
      "lovelace/config/delete",
      "lovelace/dashboards/create",
      "lovelace/dashboards/delete",
      "lovelace/config",
      "search/related",
      "call_service",
      "config/entity_registry/remove",
      "config/automation/delete",
    ]) {
      await expect(client.write(t, {})).rejects.toThrow(/doesn't make that change/);
    }
    expect(ha.opened()).toBe(0);
    // And the only entity change a rename needs is the update that is already allowed.
    expect(WRITE_COMMANDS.has("config/entity_registry/update")).toBe(true);
    expect([...WRITE_COMMANDS].filter((t) => /remove|delete/.test(t) && !/^config\/(floor|area|label|category)_registry\/delete$/.test(t))).toEqual([]);
  });

  it("keeps Home Assistant's error code on a rejected command, so 'no config found' can be told apart", async () => {
    const ha = fakeHa({ answer: (m) => ({ type: "result", id: m.id, success: false, error: { code: "config_not_found", message: "No config found." } }) });
    const client = new HaSocket("ws://x", "good", ha.factory);
    const error = await client.command("lovelace/config", { url_path: "auto" }).catch((e: Error) => e);
    expect(error).toMatchObject({ message: "No config found.", code: "config_not_found" });
  });
});

describe("act", () => {
  const off: ControlAction = { domain: "automation", service: "turn_off", entityIds: ["automation.a"], data: { stop_actions: true } };
  const on: ControlAction = { domain: "automation", service: "turn_on", entityIds: ["automation.a"] };

  it("sends call_service for the named entities, and nothing through command() or write()", async () => {
    const ha = fakeHa();
    const socket = new HaSocket("ws://ha.test", "good", ha.factory);
    await socket.act(off);
    await socket.act(on);
    expect(ha.sent.slice(1)).toEqual([
      {
        id: expect.any(Number),
        type: "call_service",
        domain: "automation",
        service: "turn_off",
        target: { entity_id: ["automation.a"] },
        service_data: { stop_actions: true },
      },
      { id: expect.any(Number), type: "call_service", domain: "automation", service: "turn_on", target: { entity_id: ["automation.a"] } },
    ]);
    await expect(socket.command("call_service", {})).rejects.toThrow("isn't a read");
    await expect(socket.write("call_service", {})).rejects.toThrow("doesn't make that change");
    expect(READ_COMMANDS.has("call_service") || WRITE_COMMANDS.has("call_service")).toBe(false);
  });

  it.each([
    ["another service", { ...on, service: "trigger" }],
    ["another domain", { ...on, domain: "homeassistant", entityIds: ["light.a"] }],
    ["an inherited name", { ...on, domain: "constructor", service: "name" }],
    ["no entities", { ...on, entityIds: [] }],
    ["too many", { ...on, entityIds: Array.from({ length: 101 }, (_, i) => `automation.a${i}`) }],
    ["another domain's entity", { ...on, entityIds: ["light.a"] }],
    ["all", { ...on, entityIds: ["all"] }],
    ["an area", { ...on, areaId: "study" } as ControlAction],
    ["a target in the data", { ...on, data: { area_id: "study" } }],
    ["data turn_on doesn't take", { ...on, data: { stop_actions: true } }],
    ["no stop_actions", { ...off, data: undefined }],
    ["stop_actions false", { ...off, data: { stop_actions: false } }],
  ])("refuses %s", (_, action) => {
    expect(() => assertControlAction(action)).toThrow("Refusing");
  });
});

describe("the control table", () => {
  const call = (name: string, data?: Record<string, unknown>): ControlAction => {
    const [domain, service] = name.split(".");
    return { domain, service, entityIds: [`${domain}.a`], ...(data ? { data } : {}) };
  };

  it.each([
    ["light.turn_on", undefined],
    ["light.turn_on", { brightness_pct: 1, color_temp_kelvin: 10000 }],
    ["climate.set_temperature", { temperature: -50 }],
    ["climate.set_hvac_mode", { hvac_mode: "heat_cool" }],
    ["media_player.volume_set", { volume_level: 0 }],
    ["cover.set_cover_position", { position: 100 }],
  ])("takes %s %j", (name, data) => {
    expect(() => assertControlAction(call(name, data))).not.toThrow();
  });

  it.each([
    ["homeassistant.turn_on", undefined],
    ["light.toggle", undefined],
    ["automation.trigger", undefined],
    ["button.press", undefined],
    ["siren.turn_on", undefined],
    ["alarm_control_panel.alarm_disarm", undefined],
    ["light.turn_on", { brightness_pct: 0 }],
    ["light.turn_on", { brightness_pct: 50.5 }],
    ["light.turn_on", { effect: "x" }],
    ["light.turn_off", { transition: 1 }],
    ["lock.unlock", { code: "1234" }],
    ["fan.set_percentage", undefined],
    ["cover.set_cover_position", { position: "50" }],
    ["climate.set_temperature", { temperature: Number.POSITIVE_INFINITY }],
    ["climate.set_hvac_mode", { hvac_mode: "boost" }],
    ["media_player.volume_set", { volume_level: 1.01 }],
    ["script.turn_on", { variables: {} }],
  ])("refuses %s %j", (name, data) => {
    expect(() => assertControlAction(call(name, data))).toThrow(/Refusing/);
  });
});

describe("subscriptions", () => {
  // Events are pushed by hand; `first` arrives before the result.
  function subscribingHa(first?: unknown, answer = true) {
    const fake = fakeHa();
    let sock!: SocketLike;
    const factory = () => {
      sock = fake.factory();
      const send = sock.send.bind(sock);
      sock.send = (data) => {
        const msg = JSON.parse(data) as { id: number; type: string };
        if (msg.type !== "subscribe_entities") return send(data);
        fake.sent.push(msg);
        queueMicrotask(() => {
          if (first) sock.onmessage?.({ data: JSON.stringify({ id: msg.id, type: "event", event: first }) });
          if (answer) sock.onmessage?.({ data: JSON.stringify({ id: msg.id, type: "result", success: true, result: null }) });
          else sock.close();
        });
      };
      return sock;
    };
    const push = (id: number, event: unknown) => sock.onmessage?.({ data: JSON.stringify({ id, type: "event", event }) });
    return { factory, sent: fake.sent, push, drop: () => sock.close() };
  }

  it("subscribes only to entity states, with nothing but entity ids", async () => {
    const ha = subscribingHa();
    const client = new HaSocket("ws://x", "good", ha.factory);
    for (const type of ["subscribe_events", "call_service", "get_states"])
      await expect(
        client.subscribe(
          type,
          {},
          () => {},
          () => {},
        ),
      ).rejects.toThrow(/subscription Taxis makes/);
    for (const payload of [{ event_type: "x" }, { entity_ids: "light.a" }, { entity_ids: ["light"] }, { entity_ids: [1] }])
      await expect(
        client.subscribe(
          "subscribe_entities",
          payload,
          () => {},
          () => {},
        ),
      ).rejects.toThrow(/entity ids/);
    expect(ha.sent).toEqual([]);
    await expect(client.command("subscribe_entities")).rejects.toThrow(/isn.t a read/);
    await expect(client.write("subscribe_entities")).rejects.toThrow(/doesn't make that change/);
  });

  it("passes events on, also one before the result, until unsubscribed", async () => {
    const ha = subscribingHa("early");
    const client = new HaSocket("ws://x", "good", ha.factory);
    const heard: unknown[] = [];
    let closed = 0;
    const end = await client.subscribe(
      "subscribe_entities",
      { entity_ids: ["light.a"] },
      (e) => heard.push(e),
      () => closed++,
    );
    const id = ha.sent.at(-1)!.id as number;
    ha.push(id, "later");
    end();
    end();
    ha.push(id, "after");
    expect(heard).toEqual(["early", "later"]);
    expect(ha.sent.filter((m) => m.type === "unsubscribe_events")).toEqual([{ id: id + 1, type: "unsubscribe_events", subscription: id }]);
    ha.drop();
    expect(closed).toBe(0);
  });

  it("says so when another request times out, without waiting for the socket to close", async () => {
    const ha = subscribingHa();
    let sock!: SocketLike;
    const factory = () => {
      sock = ha.factory();
      const send = sock.send.bind(sock);
      sock.send = (data) => {
        if ((JSON.parse(data) as { type: string }).type !== "get_config") send(data);
      };
      // Half-open: closing never completes.
      sock.close = () => {};
      return sock;
    };
    const client = new HaSocket("ws://x", "good", factory, 20);
    let closed = 0;
    await client.subscribe(
      "subscribe_entities",
      {},
      () => {},
      () => closed++,
    );
    await expect(client.command("get_config")).rejects.toThrow(/did not answer/);
    expect(closed).toBe(1);
    sock.onclose?.({});
    expect(closed).toBe(1);
  });

  it("says once that the connection dropped, and only for a subscription that started", async () => {
    const ha = subscribingHa();
    const client = new HaSocket("ws://x", "good", ha.factory);
    let closed = 0;
    const end = await client.subscribe(
      "subscribe_entities",
      {},
      () => {},
      () => closed++,
    );
    ha.drop();
    ha.drop();
    end();
    expect(closed).toBe(1);
    expect(ha.sent.some((m) => m.type === "unsubscribe_events")).toBe(false);

    const failing = subscribingHa(undefined, false);
    let other = 0;
    await expect(
      new HaSocket("ws://x", "good", failing.factory).subscribe(
        "subscribe_entities",
        {},
        () => {},
        () => other++,
      ),
    ).rejects.toThrow(/closed/);
    expect(other).toBe(0);
  });
});

describe("a connection that closes with a call on its way", () => {
  it("says the call was sent", async () => {
    let socket: SocketLike;
    const ha = fakeHa();
    const client = new HaSocket("ws://ha.test", "good", () => {
      socket = ha.factory();
      const send = socket.send.bind(socket);
      socket.send = (data) => (data.includes("call_service") ? socket.onclose?.({}) : send(data));
      return socket;
    });
    await expect(client.act({ domain: "automation", service: "turn_on", entityIds: ["automation.a"] })).rejects.toMatchObject({ sent: true });
  });
});
