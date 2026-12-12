import { describe, expect, it } from "vitest";
import { buildHierarchy, type RawRegistry } from "../server/model/hierarchy.ts";
import { assessHouse, EMPTY_GUIDE, type GuideGoal } from "./guide.ts";
import { buildHomeRoomReport, projectHomeRoomReport, type HomeRoomReportInput } from "./home-room-report.ts";
import { EMPTY_INVENTORY, setCounts, setTvOccupancyNotApplicable, setTvOccupancyRole } from "./inventory.ts";
import { DEFAULT_NAMING } from "./naming.ts";
import { EMPTY_PARAMETERS, setParameter } from "./parameters.ts";
import { NOTHING_INSTALLED } from "./recipes.ts";
import type { Change } from "./types.ts";

const at = "2026-10-28T00:00:00Z";
const naming = { ...DEFAULT_NAMING, areaCodes: { alpha: "alpha", empty: "empty", zeta: "zeta" } };
type FixtureEntity = {
  id: string;
  area?: string | null;
  deviceClass?: string;
  state?: string;
  disabled?: boolean;
  restored?: boolean;
  platform?: string;
  members?: string[];
};

function fixture(entities: FixtureEntity[], goals: GuideGoal[] = []): HomeRoomReportInput {
  const raw: RawRegistry = {
    config: { location_name: "Private fixture home" },
    floors: [{ floor_id: "private_floor_key", name: "Private fixture floor" }],
    areas: [
      { area_id: "zeta", name: "Private fixture last" },
      { area_id: "alpha", name: "Private fixture first", floor_id: "private_floor_key" },
      { area_id: "empty", name: "Private fixture empty" },
    ],
    devices: [{ id: "private_device", name: "Private fixture device", area_id: "empty" }],
    labels: [],
    entities: entities.map(({ id, area, platform, disabled }) => ({
      entity_id: id,
      unique_id: id,
      area_id: area === undefined ? "alpha" : area,
      platform: platform ?? "demo",
      disabled_by: disabled ? "user" : undefined,
    })),
    states: entities.map(({ id, state, restored, deviceClass, members }) => ({
      entity_id: id,
      state: state ?? "off",
      attributes: { device_class: deviceClass, restored, entity_id: members, friendly_name: `Private fixture ${id}` },
    })),
  };
  return {
    h: buildHierarchy(raw, at),
    inventory: EMPTY_INVENTORY,
    naming,
    parameters: EMPTY_PARAMETERS,
    guide: goals.length ? { areas: { alpha: { profile: "living", goals } } } : EMPTY_GUIDE,
    installed: NOTHING_INSTALLED,
    changes: [],
  };
}

const room = (input: HomeRoomReportInput, id = "alpha") => buildHomeRoomReport(input).rooms.find(({ areaId }) => areaId === id)!;
const lamp = { id: "light.private_lamp" };
const motion = { id: "binary_sensor.private_motion", deviceClass: "motion" };
const temp = { id: "sensor.private_temp", deviceClass: "temperature", state: "20" };
const change = (targetId: string, before: Record<string, unknown>, after: Record<string, unknown>): Change => ({
  id: 1,
  kind: "entity",
  op: "update",
  targetId,
  scope: null,
  before,
  after,
  createdAt: at,
});

describe("whole-home room report", () => {
  it("retains every area, puts directly observed problems first and leaves unknown room hardware open", () => {
    const report = buildHomeRoomReport(fixture([temp, { ...motion, area: "zeta", state: "unavailable" }, { ...lamp, area: null }]));
    expect(report.coverage).toEqual({ areas: 3, assessed: 3, unassigned: 1, pendingChanges: 0 });
    expect(report.caveats).toEqual([]);
    expect(report.rooms.map(({ areaId, ref, priority }) => [areaId, ref, priority])).toEqual([
      ["zeta", 3, "attention"],
      ["alpha", 1, "ready"],
      ["empty", 2, "no-evidence"],
    ]);
    expect(report.rooms[0].issues[0]).toMatchObject({ kind: "unavailable", entityIds: [motion.id] });
    expect(report.rooms[1]).toMatchObject({ equipment: { sensors: 1, assigned: 1, reporting: 1 }, outcomes: [], helpers: [] });
    expect(report.rooms[2]).toMatchObject({ equipment: { devices: 1, assigned: 0 }, outcomes: [], helpers: [] });
  });

  it("keeps partial inventory, recipes and missing supplied assessments visible without a ready verdict", () => {
    const input = fixture([temp, { ...lamp, area: "zeta" }]);
    const report = buildHomeRoomReport({ ...input, inventory: null, guide: null, installed: null });
    expect(report.caveats).toEqual(["settings", "assessments", "recipe-read"]);
    expect(report.coverage).toMatchObject({ assessed: 0, areas: 3 });
    expect(report.rooms.find(({ areaId }) => areaId === "alpha")).toMatchObject({ priority: "review", equipment: { reporting: 1 }, outcomes: [] });
    const assessments = assessHouse(input.h, EMPTY_INVENTORY, naming, EMPTY_PARAMETERS, EMPTY_GUIDE, NOTHING_INSTALLED, []);
    const partial = buildHomeRoomReport({ ...input, assessments: assessments.filter(({ areaId }) => areaId === "alpha") });
    expect(partial.coverage).toMatchObject({ assessed: 1, areas: 3 });
    expect(partial.caveats).toEqual(["assessments"]);
    expect(partial.rooms.find(({ areaId }) => areaId === "zeta")).toMatchObject({ outcomes: [], priority: "review" });
    expect(buildHomeRoomReport({ ...input, assessments: [] }).coverage.assessed).toBe(0);
  });

  it("recovers disabled-only equipment as evidence even when its ID was omitted by a reused assessment", () => {
    const input = fixture([lamp, { ...motion, disabled: true }], ["lighting", "occupancy"]);
    const assessments = assessHouse(input.h, EMPTY_INVENTORY, naming, EMPTY_PARAMETERS, input.guide!, NOTHING_INSTALLED, []);
    for (const goal of assessments.find(({ areaId }) => areaId === "alpha")!.automations) {
      const check = goal.required.find(({ key }) => key === "activity");
      if (check) {
        check.entityIds = [];
        check.status = "missing";
      }
    }
    const alpha = room({ ...input, assessments });
    expect(alpha).toMatchObject({ priority: "attention", equipment: { disabled: 1, reporting: 1, assigned: 2 } });
    expect(alpha.issues.filter(({ kind }) => kind === "disabled")).toEqual([expect.objectContaining({ entityIds: [motion.id] })]);
    expect(alpha.outcomes.find(({ key }) => key === "occupancy")?.issues).toEqual([expect.objectContaining({ kind: "disabled", entityIds: [motion.id] })]);
    expect(alpha.issues.some(({ kind }) => kind === "helper")).toBe(false);
  });

  it("separates restored, unavailable, excluded and unresolved state without counting derived helpers twice", () => {
    const input = fixture(
      [
        lamp,
        motion,
        { ...temp, restored: true },
        { id: "sensor.private_no_reading", deviceClass: "temperature", state: "unknown" },
        { id: "binary_sensor.private_contact", deviceClass: "door", state: "unavailable" },
        { id: "binary_sensor.private_excluded", deviceClass: "door" },
        { id: "light.alpha_all", platform: "group", members: [lamp.id] },
        { id: "binary_sensor.some_helper", deviceClass: "motion", platform: "template" },
      ],
      ["lighting", "openings"],
    );
    const alpha = room({ ...input, inventory: setCounts(input.h, EMPTY_INVENTORY, "binary_sensor.private_excluded", false) });
    expect(alpha.equipment).toEqual({
      devices: 0,
      sensors: 5,
      lights: 1,
      assigned: 6,
      reporting: 2,
      disabled: 0,
      queued: 0,
      restored: 1,
      unavailable: 1,
      excluded: 1,
      unverified: 1,
    });
    expect(alpha.issues[0]).toMatchObject({ kind: "unavailable", entityIds: ["binary_sensor.private_contact"] });
    expect(alpha.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "restored", entityIds: [temp.id] }),
        expect.objectContaining({ kind: "unverified", entityIds: ["sensor.private_no_reading"] }),
      ]),
    );
  });

  it("defers required helper work until the evidence is ready and never demands a merely suggested helper", () => {
    const observed = fixture([lamp, motion, temp]);
    const suggested = room(observed);
    expect(suggested.outcomes.find(({ key }) => key === "motion_lights")).toMatchObject({ selected: false, required: 2, reporting: 2, issues: [] });
    expect(suggested.issues).toEqual([]);
    const alpha = room(fixture([lamp, motion, temp], ["lighting", "occupancy"]));
    expect(alpha.helpers).toEqual([
      expect.objectContaining({ key: "lights", status: "create", existingEntityId: null, next: { kind: "helpers", label: "Review helper plan" } }),
    ]);
    expect(alpha.issues).toEqual([expect.objectContaining({ kind: "helper", outcome: "motion_lights" })]);
    const missing = room(fixture([lamp, { ...motion, state: "unavailable" }], ["lighting"]));
    expect(missing.issues.some(({ kind }) => kind === "helper")).toBe(false);
    const restored = room(fixture([lamp, motion, { id: "light.alpha_all", platform: "group", members: [lamp.id], restored: true }], ["lighting"]));
    expect(restored.helpers).toContainEqual(expect.objectContaining({ key: "lights", status: "unverified", existingEntityId: "light.alpha_all" }));
  });

  it("keeps wrong-role sources and opted-out TVs from satisfying occupancy", () => {
    const tv = { id: "media_player.private_tv", deviceClass: "tv" };
    const input = fixture([tv]);
    expect(room(input).outcomes).toEqual([]);
    const holds = setTvOccupancyRole(input.h, EMPTY_INVENTORY, tv.id, "holds");
    expect(room({ ...input, inventory: holds }).outcomes.find(({ key }) => key === "occupancy")).toMatchObject({
      selected: false,
      reporting: 0,
      issues: [expect.objectContaining({ kind: "selection", entityIds: [tv.id] })],
    });
    expect(room({ ...input, inventory: setTvOccupancyNotApplicable(holds, "alpha", true) }).outcomes).toEqual([]);
  });

  it("positions the room's queued issue first and doesn't reuse a reading planned to move", () => {
    const input = fixture([lamp, motion], ["lighting"]);
    const changes = [change(motion.id, { area_id: "alpha" }, { area_id: "zeta" })];
    const report = buildHomeRoomReport({ ...input, changes });
    expect(report.caveats).toEqual(["pending"]);
    expect(report.coverage.pendingChanges).toBe(1);
    const alpha = report.rooms.find(({ areaId }) => areaId === "alpha")!;
    expect(alpha).toMatchObject({ next: { kind: "changes" }, equipment: { queued: 1, reporting: 1 }, priority: "review" });
    expect(alpha.issues[0]).toMatchObject({ kind: "queued", entityIds: [motion.id] });
    expect(report.rooms.find(({ areaId }) => areaId === "zeta")?.issues[0]).toMatchObject({ kind: "queued" });
  });

  it("reports an unassigned saved night-light selection without guessing where it belongs", () => {
    const unassigned = { id: "light.private_spare", area: null };
    const input = fixture([motion, lamp, unassigned], ["night"]);
    const parameters = setParameter(EMPTY_PARAMETERS, { level: "area", id: "alpha" }, "night_lights", [unassigned.id]);
    const report = buildHomeRoomReport({ ...input, parameters });
    const alpha = report.rooms.find(({ areaId }) => areaId === "alpha")!;
    expect(alpha.outcomes.find(({ key }) => key === "motion_lights")).toMatchObject({
      required: 3,
      reporting: 2,
      issues: [expect.objectContaining({ kind: "unassigned", entityIds: [unassigned.id] })],
    });
    expect(report.coverage.unassigned).toBe(1);
    expect(report.rooms.filter(({ issues }) => issues.some(({ kind }) => kind === "unassigned")).map(({ areaId }) => areaId)).toEqual(["alpha"]);
    expect(projectHomeRoomReport(report).rooms.find(({ ref }) => ref === alpha.ref)?.gaps).toContainEqual({
      outcome: "motion_lights",
      requirement: "night-target",
      issue: "unassigned",
    });
  });

  it("identifies which required source failed when the outcome counts match", () => {
    const lighting = (entities: FixtureEntity[]) => {
      const report = projectHomeRoomReport(buildHomeRoomReport(fixture(entities, ["lighting"])));
      return report.rooms.find(({ ref }) => ref === 1)!;
    };
    const activityGap = lighting([lamp, { ...motion, state: "unavailable" }]);
    const lightsGap = lighting([{ ...lamp, state: "unavailable" }, motion]);
    const outcome = (projected: typeof activityGap) => projected.outcomes.find(({ key }) => key === "motion_lights");
    expect(outcome(activityGap)).toEqual(outcome(lightsGap));
    expect(outcome(activityGap)).toMatchObject({ required: 2, reporting: 1, issues: ["unavailable"] });
    expect(activityGap.gaps.filter(({ outcome }) => outcome === "motion_lights")).toEqual([
      { outcome: "motion_lights", requirement: "activity", issue: "unavailable" },
    ]);
    expect(lightsGap.gaps.filter(({ outcome }) => outcome === "motion_lights")).toEqual([
      { outcome: "motion_lights", requirement: "lights", issue: "unavailable" },
    ]);

    const roomSensors = fixture(
      [
        { id: "fan.private_fan" },
        { id: "sensor.private_humidity", deviceClass: "humidity", disabled: true },
        { id: "binary_sensor.private_window", deviceClass: "window", state: "unavailable" },
      ],
      ["ventilation", "openings"],
    );
    expect(projectHomeRoomReport(buildHomeRoomReport(roomSensors)).rooms.find(({ ref }) => ref === 1)?.gaps).toEqual([
      { outcome: "bathroom_fan", requirement: "humidity", issue: "disabled" },
      { outcome: "left_open", requirement: "contacts", issue: "unavailable" },
    ]);
  });

  it("projects an unexpected assessment key to a fixed category without leaking the original fields", () => {
    const input = fixture([lamp], ["lighting"]);
    const assessments = assessHouse(input.h, EMPTY_INVENTORY, naming, EMPTY_PARAMETERS, input.guide!, NOTHING_INSTALLED, []);
    const lighting = assessments.find(({ areaId }) => areaId === "alpha")!.automations.find(({ key }) => key === "motion_lights")!;
    const source = lighting.required.find(({ key }) => key === "activity")!;
    source.key = "binary_sensor.private_assessment";
    source.label = "Private source label";
    source.advice = "Private source advice";
    source.entityIds = ["binary_sensor.private_entity"];
    const report = projectHomeRoomReport(buildHomeRoomReport({ ...input, assessments }));
    expect(report.rooms.find(({ ref }) => ref === 1)?.gaps.filter(({ outcome }) => outcome === "motion_lights")).toEqual([
      { outcome: "motion_lights", requirement: "other", issue: "no-evidence" },
    ]);
    expect(JSON.stringify(report)).not.toMatch(/private_|Private source|entityIds|advice/i);
  });

  it("projects only stable room references, fixed categories and counts", () => {
    const input = fixture([lamp, motion, { ...temp, area: "zeta", state: "unavailable" }], ["lighting"]);
    const local = buildHomeRoomReport(input);
    const projection = projectHomeRoomReport(local);
    expect(projection.rooms.map(({ ref }) => ref)).toEqual(local.rooms.map(({ ref }) => ref));
    const alpha = projection.rooms.find(({ ref }) => ref === 1)!;
    expect(alpha).toMatchObject({
      priority: "review",
      equipment: { lights: 1, sensors: 1, assigned: 2, reporting: 2 },
      next: "helpers",
      outcomes: [
        expect.objectContaining({ key: "motion_lights", selected: true, required: 2, reporting: 2, issues: ["helper"] }),
        expect.objectContaining({ key: "occupancy" }),
      ],
      helpers: [{ key: "lights", status: "create" }],
      gaps: [{ outcome: "motion_lights", requirement: "helper-lights", issue: "helper" }],
    });
    expect(Object.keys(alpha)).toEqual(["ref", "priority", "equipment", "outcomes", "helpers", "issues", "next", "gaps"]);
    const serialized = JSON.stringify(projection);
    for (const data of ["Private fixture", "private_", "zeta", "alpha", "floor", at, "prerequisites", "entityIds", "existingEntityId"]) {
      expect(serialized).not.toContain(data);
    }
    const revised = buildHomeRoomReport(fixture([{ ...lamp, state: "unavailable" }, motion, { ...temp, area: "zeta" }], ["lighting"]));
    expect(revised.rooms[0]).toMatchObject({ ref: 1, areaId: "alpha", priority: "attention" });
    expect(revised.rooms.find(({ areaId }) => areaId === "zeta")?.ref).toBe(local.rooms[0].ref);
  });
});
