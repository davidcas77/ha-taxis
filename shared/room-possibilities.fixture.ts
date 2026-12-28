// A small house for the room possibilities tests: a living room with a bit of
// everything and a bathroom with a fan.
import { buildHierarchy, type RawRegistry } from "../server/model/hierarchy.ts";

export function house() {
  const raw: RawRegistry = {
    config: { location_name: "Possibility test house" },
    floors: [{ floor_id: "ground", name: "Ground" }],
    areas: [
      { area_id: "living_room", name: "Living room", floor_id: "ground" },
      { area_id: "bathroom", name: "Bathroom", floor_id: "ground" },
    ],
    devices: [],
    labels: [],
    entities: [],
    states: [],
  };
  const add = (area: string | null, id: string, state = "off", dc?: string, extra: Record<string, unknown> = {}) => {
    raw.entities.push({
      entity_id: id,
      area_id: area,
      platform: "demo",
      original_device_class: dc,
      original_name: id.split(".")[1].replaceAll("_", " "),
    } as RawRegistry["entities"][number]);
    raw.states.push({ entity_id: id, state, attributes: { ...(dc ? { device_class: dc } : {}), ...extra } } as RawRegistry["states"][number]);
  };
  return { raw, add, get: () => buildHierarchy(structuredClone(raw), "2026-12-28T00:00:00Z") };
}

export function furnished() {
  const home = house();
  home.add("living_room", "binary_sensor.living_pir", "off", "motion");
  home.add("living_room", "light.living_ceiling");
  home.add("living_room", "light.living_lamp");
  home.add("living_room", "sensor.living_light_meter", "20", "illuminance");
  home.add("living_room", "climate.living_ac", "off", undefined, { hvac_modes: ["off", "cool", "heat"] });
  home.add("living_room", "binary_sensor.living_window_contact", "off", "window");
  home.add("living_room", "sensor.living_thermometer", "21", "temperature");
  home.add("living_room", "media_player.living_speaker_a", "idle", "speaker");
  home.add("living_room", "media_player.living_speaker_b", "idle", "speaker");
  home.add("bathroom", "fan.bathroom_fan");
  home.add("bathroom", "sensor.bathroom_hygrometer", "55", "humidity");
  return home;
}
