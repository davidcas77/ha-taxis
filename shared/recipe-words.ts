// What each of Taxis' own recipes does, in one plain sentence. Taxis wrote the
// blueprints, so it need not fall back to their names. `inputs` are the blueprint
// inputs that hold what the sentence names.
import type { Phrase } from "./automation-words.ts";
import type { RecipeKey } from "./blueprints/types.ts";

// The optional parts of a recipe that change what it switches, when set.
export type RecipeOption = "lux" | "valve" | "return" | "hvac" | "motion" | "lights" | "media";
export const RECIPE_OPTIONS: Partial<Record<RecipeKey, Partial<Record<RecipeOption, string>>>> = {
  motion_lights: { lux: "lux_entity" },
  area_climate: { hvac: "auto_hvac_on" },
  exterior_lights: { motion: "motion_entities" },
  leak_alert: { valve: "valve_entity" },
  house_presence: { return: "end_on_return" },
  goodbye: { lights: "light_target", media: "media_entities" },
};

type Said = { has: (option: RecipeOption) => boolean; valve: Phrase | null };
type RecipeWords = { inputs: readonly string[]; say: (who: Phrase | null, said: Said) => Phrase };

const around =
  (before: string, fallback: string, after: string): RecipeWords["say"] =>
  (who) => [before, ...(who ?? [fallback]), after];
const fixed =
  (text: string): RecipeWords["say"] =>
  () => [text];

export const RECIPE_WORDS: Record<RecipeKey, RecipeWords> = {
  occupancy: { inputs: ["occupied_entity"], say: around("Keeps ", "the room's occupied sensor", " on while someone is there.") },
  // The named room: the light group is only what it watches and turns off.
  motion_lights: {
    inputs: ["light_target"],
    say: (who, { has }) => [
      "Turns lights in ",
      ...(who ?? ["the room"]),
      ` on when someone is there${has("lux") ? " and it is dark" : ""}, and off when nobody is.`,
    ],
  },
  media_off: { inputs: ["speaker_entities", "tv_entities"], say: around("Turns off ", "the speakers and TVs", " after the room has been empty for a while.") },
  area_climate: {
    inputs: ["climate_entities"],
    say: (who, { has }) => [
      "Sets ",
      ...(who ?? ["the thermostats"]),
      ` by the schedule, open windows and whether someone is there${has("hvac") ? ", and switches heating or cooling on and off" : ""}.`,
    ],
  },
  bathroom_fan: { inputs: ["fan_entities"], say: around("Runs ", "the fan", " while the air is humid.") },
  exterior_lights: {
    inputs: ["light_target"],
    say: (who, { has }) => [
      "Turns ",
      ...(who ?? ["the outdoor lights"]),
      ` on at sunset and off later${has("motion") ? ", and on again for motion or an arrival" : ""}.`,
    ],
  },
  left_open: { inputs: ["door_entities", "window_entities"], say: around("Tells you when ", "a door or window", " is left open.") },
  appliance_done: { inputs: ["power_entities"], say: around("Tells you when the appliance on ", "a power sensor", " has finished.") },
  announce: { inputs: [], say: fixed("Speaks a message in the rooms where someone is awake.") },
  leak_alert: {
    inputs: ["leak_entities"],
    say: (who, { has, valve }) => [
      "Warns you when ",
      ...(who ?? ["a water sensor"]),
      " gets wet",
      ...(has("valve") ? [", and closes ", ...(valve ?? ["the water valve"])] : []),
      ".",
    ],
  },
  covers_sun: { inputs: ["cover_entities"], say: around("Closes ", "the covers", " against the sun and opens them in the morning.") },
  battery_low: { inputs: [], say: fixed("Sends you a daily list of low batteries.") },
  unavailable_watch: { inputs: [], say: fixed("Warns you when something Taxis relies on stops reporting.") },
  house_presence: {
    inputs: ["away_entity"],
    say: (who, { has }) => [
      "Turns ",
      ...(who ?? ["away mode"]),
      ` on when the house has been empty for a while${has("return") ? ", and off again when someone returns" : ""}.`,
    ],
  },
  goodbye: {
    inputs: [],
    say: (_who, { has }) => {
      const off = [has("lights") ? "lights" : "", has("media") ? "media" : ""].filter(Boolean).join(" and ");
      return [`${off ? `Turns off the ${off} and sets` : "Sets"} away mode when you leave.`];
    },
  },
};
