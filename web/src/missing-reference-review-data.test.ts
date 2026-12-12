import { describe, expect, it } from "vitest";
import { buildHierarchy, type RawRegistry } from "../../server/model/hierarchy.ts";
import type { HealthFinding } from "../../shared/health.ts";
import { inspectReferenceCandidates, rulesUsingMissingReference, sameReferenceRead } from "./missing-reference-review-data.ts";

const old = "binary_sensor.demo_workshop_contact_old";
const fetched = "2026-01-10T09:00:00Z";

function house() {
  const sensors = [
    { suffix: "reporting", state: "off", area: "workshop", deviceClass: "door", entry: "working" },
    { suffix: "offline", state: "unavailable", area: "workshop", deviceClass: "opening", entry: "bridge" },
    { suffix: "disabled", state: "off", area: "workshop", deviceClass: "door", entry: "working" },
    { suffix: "restored", state: "on", area: "workshop", deviceClass: "door", entry: "working" },
    { suffix: "unknown", state: "unknown", area: "workshop", deviceClass: "door", entry: "working" },
    { suffix: "wrong_area", state: "off", area: "office", deviceClass: "door", entry: "working" },
    { suffix: "wrong_class", state: "off", area: "workshop", deviceClass: "motion", entry: "working" },
    { suffix: "override_conflict", state: "off", area: "workshop", deviceClass: "door", entry: "working" },
    { suffix: "wrong_override", state: "off", area: "workshop", deviceClass: "door", entry: "working" },
    { suffix: "status_missing", state: "off", area: "workshop", deviceClass: "door", entry: "unknown" },
    { suffix: "aggregate", state: "off", area: "workshop", deviceClass: "door", entry: "working" },
  ];
  const entityId = (suffix: string) => "binary_sensor.demo_workshop_contact_" + suffix;
  const raw: RawRegistry = {
    config: {},
    floors: [],
    areas: [
      { area_id: "workshop", name: "Workshop" },
      { area_id: "office", name: "Office" },
    ],
    devices: sensors.map(({ suffix, area }) => ({ id: suffix, name: suffix, area_id: area })),
    labels: [],
    integrations: [
      { entry_id: "bridge", domain: "mqtt", title: "Demo bridge", state: "setup_retry" },
      { entry_id: "working", domain: "zha", title: "Demo coordinator", state: "loaded" },
    ],
    entities: sensors.map(({ suffix, entry, deviceClass }) => ({
      entity_id: entityId(suffix),
      platform: suffix === "aggregate" ? "group" : "mqtt",
      device_id: suffix,
      config_entry_id: entry,
      original_device_class: deviceClass,
      device_class: suffix === "override_conflict" || suffix === "offline" ? "opening" : suffix === "wrong_override" ? "motion" : undefined,
      disabled_by: suffix === "disabled" ? "user" : undefined,
    })),
    states: sensors.map(({ suffix, state }) => ({
      entity_id: entityId(suffix),
      state,
      attributes: {
        restored: suffix === "restored",
        entity_id: suffix === "aggregate" ? [entityId("reporting")] : undefined,
        device_class: suffix === "override_conflict" || suffix === "wrong_override" ? "door" : undefined,
      },
    })),
  };
  return buildHierarchy(raw, fetched);
}

function finding(id: string, area: string | undefined = "workshop", otherUses = false): HealthFinding {
  return {
    id,
    check: "references",
    severity: "error",
    item: { kind: "automation", id, entityId: null, name: id },
    title: id,
    detail: id,
    area,
    entity: old,
    referenceReview: { [old]: { locations: [{ role: "trigger", path: "Trigger 1 · entity_id" }], otherUses } },
  };
}

describe("missing reference review", () => {
  it("uses physical type and shared room, withholding unavailable, disabled, restored, unknown and mismatched matches", () => {
    const rules = rulesUsingMissingReference([finding("Alert A"), finding("Alert B")], old);
    const { candidates, ruleRoom } = inspectReferenceCandidates(house(), old, rules);
    const byId = Object.fromEntries(candidates.map((candidate) => [candidate.entity.entityId.split("_contact_")[1], candidate]));
    expect(ruleRoom?.id).toBe("workshop");
    expect(candidates.filter((candidate) => !candidate.warnings.length).map(({ entity }) => entity.entityId)).toEqual([
      "binary_sensor.demo_workshop_contact_reporting",
    ]);
    expect(byId.offline.entry?.title).toBe("Demo bridge");
    expect(byId.offline.type).toBe("opening");
    expect(byId.offline.warnings).toEqual(["Unavailable at this read.", "Integration status is setup retry."]);
    expect(byId.disabled.warnings).toContain("Entity or device is disabled.");
    expect(byId.restored.warnings).toContain("State was restored; a fresh reading is needed.");
    expect(byId.unknown.warnings).toContain("No usable state at this read.");
    expect(byId.wrong_area.warnings).toContain("Assigned outside the affected rules’ room or unassigned.");
    expect(byId.status_missing.warnings).toContain("Integration status could not be verified.");
    expect(byId.wrong_class).toBeUndefined();
    expect(byId.override_conflict.warnings).toContain("The configured class and the current reported class differ.");
    expect(byId.wrong_override).toBeUndefined();
    expect(byId.aggregate).toBeUndefined();
  });

  it("shows a physical contact on a retrying bridge as advisory evidence for a typo shared by two unassigned rules", () => {
    const typo = "binary_sensor.demo_terrace_service_dooor";
    const h = house();
    const offline = h.entities["binary_sensor.demo_workshop_contact_offline"];
    const reporting = h.entities["binary_sensor.demo_workshop_contact_reporting"];
    const otherClass = h.entities["binary_sensor.demo_workshop_contact_wrong_class"];
    const exact = "binary_sensor.demo_terrace_service_door";
    const installed = "binary_sensor.demo_terrace_service_entrance";
    const similarMotion = "binary_sensor.demo_terrace_service_motion";
    const weaker = "binary_sensor.demo_terrace_side_door";
    h.entities = {
      [exact]: { ...offline, entityId: exact, name: "Demo Terrace Service Door" },
      [installed]: { ...reporting, entityId: installed, name: "Demo Terrace Service Entrance" },
      [similarMotion]: { ...otherClass, entityId: similarMotion, name: "Demo Terrace Service Motion" },
      [weaker]: { ...offline, entityId: weaker, name: "Demo Terrace Side Door" },
    };
    const findings = ["Door alert", "Door reminder"].map((id) => {
      const base = finding(id);
      return { ...base, area: undefined, entity: typo, referenceReview: { [typo]: base.referenceReview![old] } };
    });
    const rules = rulesUsingMissingReference(findings, typo);
    expect(rules).toHaveLength(2);
    const { candidates, ruleRoom } = inspectReferenceCandidates(h, typo, rules);
    expect(ruleRoom).toBeUndefined();
    expect(candidates.map(({ entity }) => entity.entityId)).toEqual([exact, installed]);
    expect(candidates[0]).toMatchObject({ type: "opening", sharedWords: ["terrace", "service"], entry: { state: "setup_retry" } });
    expect(candidates[0].warnings).toContain("Unavailable at this read.");
    expect(candidates[0].warnings).toContain("Integration status is setup retry.");
    for (const candidate of candidates) {
      expect(candidate.warnings).toContain("The saved ID may contain a repeated letter in “door”. Confirm which device it meant in Home Assistant.");
      expect(candidate.warnings).toContain("No shared room is recorded for the affected rules.");
    }
    expect(inspectReferenceCandidates(h, "binary_sensor.demo_terrace_service_doorx", rules).candidates).toEqual([]);
  });

  it("keeps a unique one-word match with corroborating outage evidence separate from replacement options", () => {
    const typo = "binary_sensor.demo_terrace_main_dooor";
    const sensor = "binary_sensor.demo_staircase_door_terrace";
    const report = ["Door alert", "Door reminder"].map((id) => ({ ...finding(id), area: undefined, entity: typo }));
    const rules = rulesUsingMissingReference(report, typo);
    const h = house();
    const offline = { ...h.entities["binary_sensor.demo_workshop_contact_offline"], entityId: sensor };
    const camera = "binary_sensor.demo_camera_terrace";
    const differentPlace = "binary_sensor.demo_staircase_door_cellar";
    h.entities = {
      [sensor]: offline,
      [camera]: { ...offline, entityId: camera, deviceClass: "motion", deviceClassOverride: null },
      [differentPlace]: { ...offline, entityId: differentPlace, name: "Demo Terrace stair contact" },
    };
    const inspect = () => inspectReferenceCandidates(h, typo, rules);
    expect(inspect()).toMatchObject({
      candidates: [],
      weakContact: { entity: { entityId: sensor }, sharedWords: ["terrace"], type: "opening", entry: { state: "setup_retry" } },
    });
    const duplicate = "binary_sensor.demo_other_terrace_contact";
    h.entities[duplicate] = { ...offline, entityId: duplicate };
    expect(inspect().weakContact).toBeUndefined();
    h.entities[duplicate].state = "off";
    expect(inspect().weakContact).toBeUndefined();
    delete h.entities[duplicate];
    for (const change of [
      { disabled: true },
      { hidden: true },
      { restored: true },
      { state: "unknown" },
      { state: "off" },
      { configEntryId: "working" },
      { configEntryId: null },
      { deviceClassOverride: "door" },
    ]) {
      h.entities[sensor] = { ...offline, ...change };
      expect(inspect().weakContact).toBeUndefined();
    }
    h.entities[sensor] = offline;
    expect(inspectReferenceCandidates(h, "binary_sensor.demo_staircase_dooor", rules).weakContact).toBeUndefined();
  });

  it("keeps overlapping rules deduplicated and requires a shared known room before comparing", () => {
    const second = { ...finding("Alert A", "workshop", true), entities: [old, "sensor.demo_other"] };
    const rules = rulesUsingMissingReference([finding("Alert A"), second, finding("Alert B", "office")], old);
    expect(rules).toHaveLength(2);
    expect(rules[0]).toMatchObject({
      rows: [{ role: "trigger", path: "Trigger 1 · entity_id" }],
      otherUses: true,
      otherMissingIds: ["sensor.demo_other"],
    });
    const data = inspectReferenceCandidates(house(), old, rules);
    expect(data.ruleRoom).toBeUndefined();
    expect(data.candidates.length).toBeGreaterThan(0);
    expect(data.candidates.every((candidate) => candidate.warnings.includes("No shared room is recorded for the affected rules."))).toBe(true);
  });

  it("stops a comparison when the original reappears or timestamps are unknown or disagree", () => {
    const h = house();
    h.entities[old] = h.entities["binary_sensor.demo_workshop_contact_reporting"];
    expect(inspectReferenceCandidates(h, old, rulesUsingMissingReference([finding("Alert A"), finding("Alert B")], old)).candidates).toEqual([]);
    expect(sameReferenceRead(fetched, fetched, false)).toBe(true);
    expect(sameReferenceRead(fetched, "2026-01-10T09:00:01Z", false)).toBe(false);
    expect(sameReferenceRead("invalid", "invalid", false)).toBe(false);
    expect(sameReferenceRead(fetched, null, false)).toBe(false);
    expect(sameReferenceRead(fetched, fetched, true)).toBe(false);
  });
});
