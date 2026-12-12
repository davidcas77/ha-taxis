import { describe, expect, it } from "vitest";
import { buildHierarchy, type RawRegistry } from "../../server/model/hierarchy.ts";
import { assessHouse, EMPTY_GUIDE, type GuideSettings } from "../../shared/guide.ts";
import { canonicalId, helperSuffixes } from "../../shared/helpers.ts";
import { buildHomeRoomReport, projectHomeRoomReport } from "../../shared/home-room-report.ts";
import { EMPTY_INVENTORY, setAreaType, setCounts, setRecipeWanted, type InventorySettings } from "../../shared/inventory.ts";
import { areaCodes, DEFAULT_NAMING } from "../../shared/naming.ts";
import { EMPTY_PARAMETERS } from "../../shared/parameters.ts";
import { NOTHING_INSTALLED, type RecipeInstalled } from "../../shared/recipes.ts";
import type { Change, Hierarchy } from "../../shared/types.ts";
import { reportIntegrationEvidence } from "./home-room-report-view-data.ts";
import { integrationIncidents } from "./integration-incidents.ts";
import { filterRoomGroups, roomsOverview } from "./rooms-overview-data.ts";

const fetched = "2026-12-10T09:00:00Z";
const bridge = { entry_id: "bridge", title: "Test Bridge", domain: "test", state: "setup_retry" };

function house() {
  const raw: RawRegistry = {
    config: { location_name: "Rooms overview" },
    floors: [{ floor_id: "ground", name: "Ισόγειο", level: 0 }],
    areas: [
      { area_id: "study", name: "Μελέτη", floor_id: "ground" },
      { area_id: "landing", name: "Landing" },
      { area_id: "empty", name: "Empty room" },
      { area_id: "kitchen", name: "Kitchen" },
      { area_id: "garden", name: "Garden" },
    ],
    devices: [],
    entities: [
      { entity_id: "light.desk", platform: "demo", area_id: "study" },
      { entity_id: "light.study_lights_group", platform: "group", area_id: "study" },
      { entity_id: "binary_sensor.landing_motion", platform: "demo", area_id: "landing", config_entry_id: "bridge" },
      { entity_id: "sensor.landing_temperature", platform: "demo", area_id: "landing", config_entry_id: "fallback" },
      { entity_id: "light.landing_wall", platform: "demo", area_id: "landing" },
      { entity_id: "light.kitchen_ceiling", platform: "demo", area_id: "kitchen" },
      { entity_id: "binary_sensor.kitchen_motion", platform: "demo" },
      { entity_id: "light.kitchen_garden_wall", platform: "demo" },
      { entity_id: "light.garden_path", platform: "demo", area_id: "garden" },
      { entity_id: "binary_sensor.leak_sensor", platform: "demo", area_id: "study" },
    ],
    integrations: [bridge, { ...bridge, entry_id: "fallback", title: "Other Bridge" }],
    labels: [],
    states: [
      { entity_id: "light.desk", state: "on", attributes: {} },
      { entity_id: "light.study_lights_group", state: "on", attributes: { entity_id: ["light.desk"] } },
      { entity_id: "binary_sensor.landing_motion", state: "unavailable", attributes: { device_class: "motion", friendly_name: "Landing Motion" } },
      { entity_id: "sensor.landing_temperature", state: "unknown", attributes: { device_class: "temperature" } },
      { entity_id: "light.landing_wall", state: "off", attributes: {} },
      { entity_id: "light.kitchen_ceiling", state: "off", attributes: {} },
      { entity_id: "binary_sensor.kitchen_motion", state: "off", attributes: { device_class: "motion", friendly_name: "Kitchen Motion" } },
      { entity_id: "light.kitchen_garden_wall", state: "off", attributes: {} },
      { entity_id: "light.garden_path", state: "off", attributes: {} },
      { entity_id: "binary_sensor.leak_sensor", state: "unavailable", attributes: { device_class: "moisture" } },
    ],
  };
  return buildHierarchy(raw, fetched);
}

function overview(
  h: Hierarchy,
  inventory: InventorySettings = EMPTY_INVENTORY,
  guide: GuideSettings = EMPTY_GUIDE,
  installed: RecipeInstalled | null = NOTHING_INSTALLED,
  changes: Change[] = [],
) {
  const settings = { inventory, naming: DEFAULT_NAMING, parameters: EMPTY_PARAMETERS, installed };
  return roomsOverview(h, settings, assessHouse(h, inventory, settings.naming, settings.parameters, guide, installed, changes), changes);
}

describe("Rooms overview", () => {
  it("distinguishes real physical readings, failed integrations and missing equipment", () => {
    const h = house();
    const data = overview(h);
    expect(data.get("study")?.equipment).toContain("1 light reporting");
    expect(data.get("study")?.equipment).not.toContain("2 lights reporting");
    expect(data.get("study")?.outcomes.get("motion_lights")).toMatchObject({
      title: "Occupancy start source · missing from the room",
      detail: "Review existing equipment and its area assignment.",
    });
    expect(data.get("landing")?.next).toMatchObject({
      title: "Integration needs attention",
      detail: "Test Bridge · 1 equipment entity affected. Home Assistant is retrying setup.",
    });
    expect(data.get("landing")?.outcomes.get("motion_lights")).toMatchObject({
      title: "Occupancy start source · unavailable",
      detail: expect.stringContaining("Landing Motion"),
    });
    expect(data.get("landing")?.equipment).toBe("1 light reporting · 2 equipment entities without a usable reading");
  });

  it("keeps integration evidence separate from report priority and preserves partial coverage", () => {
    const h = house();
    const report = (hierarchy: Hierarchy) =>
      buildHomeRoomReport({
        h: hierarchy,
        inventory: EMPTY_INVENTORY,
        naming: DEFAULT_NAMING,
        parameters: EMPTY_PARAMETERS,
        guide: EMPTY_GUIDE,
        installed: NOTHING_INSTALLED,
        changes: [],
      });
    expect(overview(h).get("kitchen")?.next.attention).toBe(true);
    expect(report(h).rooms.find(({ areaId }) => areaId === "kitchen")?.priority).not.toBe("attention");
    expect(projectHomeRoomReport(report(h))).toEqual(projectHomeRoomReport(report({ ...h, configEntries: {} })));
    const evidence = integrationIncidents(h);
    expect(reportIntegrationEvidence(evidence, true)).toEqual({
      status: "2 integration entries reported setup retries or failures.",
      coverage: null,
    });

    const partial = { ...h, configEntries: { bridge: h.configEntries.bridge } };
    expect(reportIntegrationEvidence(integrationIncidents(partial), true)).toEqual({
      status: "Test Bridge · Home Assistant is retrying setup.",
      coverage: "Some linked integration statuses are missing.",
    });
    expect(reportIntegrationEvidence(integrationIncidents({ ...h, configEntries: {} }), false)).toEqual({
      status: null,
      coverage: "No integration status was returned.",
    });
  });

  it("treats a matching unassigned sensor as a candidate and keeps ambiguous names out of the room", () => {
    const h = house();
    const data = overview(h);
    const kitchen = data.get("kitchen")!;
    expect(kitchen.next.title).toBe("Review possible assignments");
    expect(kitchen.next.detail).not.toContain("other");
    expect(kitchen.outcomes.get("motion_lights")).toMatchObject({
      title: "Occupancy start source · possible assignment",
      detail: expect.stringContaining("Kitchen Motion"),
    });
    expect(kitchen.equipment).toBe("1 light reporting");
    const candidateExcluded = setCounts(h, EMPTY_INVENTORY, "binary_sensor.kitchen_motion", false);
    expect(overview(h, candidateExcluded).get("kitchen")?.assignments).toBe(false);
  });

  it("uses explicit room goals, location and recipe exclusions without inventing requirements for empty areas", () => {
    const h = house();
    const inventory = setAreaType(setRecipeWanted(EMPTY_INVENTORY, "study", "motion_lights", false), "garden", "exterior");
    const guide: GuideSettings = { areas: { empty: { profile: "bathroom", goals: ["ventilation"] } } };
    const data = overview(h, inventory, guide);
    expect(data.get("study")?.outcomes.has("motion_lights")).toBe(false);
    expect(data.get("garden")?.outcomes.has("motion_lights")).toBe(false);
    expect(data.get("garden")?.outcomes.has("exterior_lights")).toBe(true);
    expect(data.get("empty")?.next).toMatchObject({ title: "Ventilation fan · missing from the room", attention: true });
    expect(overview(h).get("empty")).toMatchObject({
      empty: true,
      assignments: true,
      next: { title: "No devices or entities assigned", attention: false },
    });
    expect(overview(h).get("empty")?.outcomes.size).toBe(0);
    expect(filterRoomGroups(h, "ισογειο μελετη", data, "all", "")[0].rooms.map(({ id }) => id)).toEqual(["study"]);
    expect(filterRoomGroups(h, "", data, "assignments", "motion_lights").flatMap(({ rooms }) => rooms.map(({ id }) => id))).toEqual(["kitchen"]);
  });

  it("keeps projected changes separate from readings and leaves the room opening during incomplete reads", () => {
    const h = house();
    const changes: Change[] = [
      {
        id: 1,
        kind: "entity",
        op: "update",
        targetId: "light.desk",
        scope: null,
        before: { area_id: "empty" },
        after: { area_id: "study" },
        createdAt: fetched,
      },
    ];
    const data = overview(h, EMPTY_INVENTORY, EMPTY_GUIDE, null, changes);
    expect(data.get("study")?.next.title).toBe("Assignment changes queued");
    expect(data.get("study")?.equipment).not.toContain("light reporting");
    expect(data.get("study")?.outcomes.get("motion_lights")).toMatchObject({
      title: "Occupancy start source · missing from the room",
      detail: expect.stringContaining("1 other required input"),
    });
    expect(data.get("empty")?.next.title).toBe("Assignment changes queued");
    const partial = roomsOverview(h, null, [], changes);
    expect(partial.get("garden")?.next.title).toBe("Equipment check pending");
    expect(partial.get("study")?.next.title).toBe("Assignment changes queued");
    expect(partial.get("garden")?.outcomes.size).toBe(0);
  });

  it("reports evidence of an existing rule even when the Taxis setup has a gap", () => {
    const h = house();
    const canonical = canonicalId("light", areaCodes(h, DEFAULT_NAMING).study.code, helperSuffixes(DEFAULT_NAMING).lights);
    const installed = {
      ...NOTHING_INSTALLED,
      controllers: { [canonical]: [{ entityId: "automation.study_evening", name: "Evening rule" }] },
    };
    const data = overview(h, EMPTY_INVENTORY, EMPTY_GUIDE, installed);
    expect(data.get("study")?.outcomes.get("motion_lights")).toEqual({
      title: "Review existing control",
      detail: "Evening rule references the configured light group. Occupancy start source · missing from the room for the Taxis setup.",
      attention: false,
    });
  });
});
