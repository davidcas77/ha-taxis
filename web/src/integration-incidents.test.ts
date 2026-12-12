import { describe, expect, it } from "vitest";
import { buildHierarchy, type RawRegistry } from "../../server/model/hierarchy.ts";
import type { HealthFinding } from "../../shared/health.ts";
import { homeHealthWithoutIncidentDuplicates, integrationIncidents } from "./integration-incidents.ts";

const fetched = "2026-12-10T09:00:00Z";
const unavailable = (entity_id: string) => ({ entity_id, state: "unavailable" });

function house() {
  const raw: RawRegistry = {
    config: {},
    floors: [],
    areas: [
      { area_id: "garage", name: "Garage" },
      { area_id: "cellar", name: "Cellar" },
    ],
    devices: [
      { id: "monitor", name: "Monitor", area_id: "cellar" },
      { id: "disabled_device", name: "Disabled device", area_id: "cellar", disabled_by: "user" },
    ],
    labels: [],
    integrations: [
      { entry_id: "bridge", domain: "mqtt", title: "Cellar MQTT Bridge", state: "setup_retry" },
      { entry_id: "working", domain: "mqtt", title: "Workshop MQTT Bridge", state: "loaded" },
      { entry_id: "other", domain: "mqtt", title: "Second failed MQTT Bridge", state: "setup_error" },
      { entry_id: "disabled", domain: "mqtt", title: "Disabled MQTT Bridge", state: "setup_error", disabled_by: "user" },
      { entry_id: "not_loaded", domain: "mqtt", title: "Unloaded MQTT Bridge", state: "not_loaded" },
      { entry_id: "migration", domain: "mqtt", title: "Migration error", state: "migration_error" },
    ],
    entities: [
      { entity_id: "sensor.cellar", config_entry_id: "bridge", device_id: "monitor" },
      { entity_id: "light.garage", config_entry_id: "bridge", device_id: "monitor", area_id: "garage" },
      { entity_id: "sensor.unassigned", config_entry_id: "bridge" },
      { entity_id: "sensor.unknown", config_entry_id: "bridge", area_id: "garage" },
      { entity_id: "sensor.missing", config_entry_id: "bridge", area_id: "cellar" },
      { entity_id: "sensor.restored", config_entry_id: "bridge", area_id: "cellar" },
      { entity_id: "sensor.stale", config_entry_id: "bridge", area_id: "cellar" },
      { entity_id: "sensor.disabled", config_entry_id: "bridge", area_id: "cellar", disabled_by: "user" },
      { entity_id: "sensor.device_disabled", config_entry_id: "bridge", device_id: "disabled_device" },
      { entity_id: "sensor.disabled_entry", config_entry_id: "disabled", area_id: "cellar" },
      { entity_id: "sensor.working_entry_independent_outage", config_entry_id: "working", area_id: "cellar" },
      { entity_id: "sensor.other_entry", config_entry_id: "other", area_id: "garage" },
      { entity_id: "sensor.not_loaded", config_entry_id: "not_loaded", area_id: "garage" },
      { entity_id: "sensor.entry_status_missing", config_entry_id: "missing_entry", area_id: "garage" },
    ].map((entity) => ({ ...entity, platform: "mqtt" })),
    states: [
      ...[
        "sensor.cellar",
        "light.garage",
        "sensor.unassigned",
        "sensor.disabled",
        "sensor.device_disabled",
        "sensor.disabled_entry",
        "sensor.working_entry_independent_outage",
        "sensor.other_entry",
        "sensor.not_loaded",
        "sensor.entry_status_missing",
      ].map(unavailable),
      { ...unavailable("sensor.restored"), attributes: { restored: true } },
      { entity_id: "sensor.unknown", state: "unknown" },
      { entity_id: "sensor.stale", state: "17", last_reported: "2026-11-07T04:30:00Z" },
    ],
  };
  return buildHierarchy(raw, fetched);
}

function finding(id: string, entities: string[], check: HealthFinding["check"] = "unavailable"): HealthFinding {
  return { id, entities, check, severity: "warning", title: id, detail: id };
}

describe("Integration incidents", () => {
  it("groups by config entry and counts explicit, enabled unavailable states by effective room", () => {
    const { incidents, missingEntryCount } = integrationIncidents(house());
    expect(incidents.map(({ entry }) => entry.id)).toEqual(["bridge", "other", "migration"]);
    expect(incidents[0].unavailable.map(({ entityId }) => entityId)).toEqual(["light.garage", "sensor.cellar", "sensor.unassigned"]);
    expect(incidents[0].roomIds).toEqual(["cellar", "garage"]);
    expect(incidents[0].unverified.map(({ entityId }) => entityId)).toEqual(["sensor.missing", "sensor.restored", "sensor.unknown"]);
    expect(incidents[1].unavailable.map(({ entityId }) => entityId)).toEqual(["sensor.other_entry"]);
    expect(incidents[1].roomIds).toEqual(["garage"]);
    expect(incidents[2]).toMatchObject({ unavailable: [], unverified: [], roomIds: [] });
    expect(missingEntryCount).toBe(1);
  });

  it("leaves findings alone when integration status is unavailable", () => {
    const h = house();
    const { incidents, missingEntryCount } = integrationIncidents({ ...h, configEntries: {} });
    expect(incidents).toEqual([]);
    expect(missingEntryCount).toBe(6);
    const findings = [finding("outage", ["sensor.cellar"])];
    expect(homeHealthWithoutIncidentDuplicates(findings, incidents, fetched, fetched)).toBe(findings);
  });

  it("suppresses only unavailable findings fully covered by one incident from the same read", () => {
    const { incidents } = integrationIncidents(house());
    const duplicate = finding("same entry", ["sensor.cellar", "light.garage"]);
    const reference = finding("group", ["sensor.cellar"], "groups");
    const acrossEntries = finding("different entries", ["sensor.cellar", "sensor.other_entry"]);
    const independent = finding("independent", ["sensor.working_entry_independent_outage"]);
    const uncertain = finding("unknown is separate", ["sensor.unknown"]);
    const incomplete = finding("partial evidence", ["sensor.cellar", "sensor.entry_status_missing"]);
    const findings = [duplicate, reference, acrossEntries, independent, uncertain, incomplete];
    expect(homeHealthWithoutIncidentDuplicates(findings, incidents, fetched, fetched)).toEqual(findings.slice(1));
    expect(homeHealthWithoutIncidentDuplicates(findings, incidents, undefined, fetched)).toBe(findings);
    expect(homeHealthWithoutIncidentDuplicates(findings, incidents, "2026-12-10T08:59:59Z", fetched)).toBe(findings);
    expect(homeHealthWithoutIncidentDuplicates(findings, incidents, "2026-12-10T09:00:01Z", fetched)).toBe(findings);
  });
});
