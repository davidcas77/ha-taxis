// What each of Taxis' own recipes does, in one plain sentence. Taxis wrote the
// blueprints, so it need not fall back to their names. `inputs` are the blueprint
// inputs that hold what the sentence names.
import type { Phrase } from "./automation-words.ts";
import type { RecipeKey } from "./blueprints/types.ts";

type RecipeWords = { inputs: readonly string[]; say: (who: Phrase | null) => Phrase };

const around =
  (before: string, fallback: string, after: string): RecipeWords["say"] =>
  (who) => [before, ...(who ?? [fallback]), after];
const fixed =
  (text: string): RecipeWords["say"] =>
  () => [text];

export const RECIPE_WORDS: Record<RecipeKey, RecipeWords> = {
  occupancy: { inputs: ["occupied_entity"], say: around("Keeps ", "the room's occupied sensor", " on while someone is there.") },
  motion_lights: { inputs: ["light_target"], say: around("Turns ", "the room's lights", " on when someone is there and off when nobody is.") },
  media_off: { inputs: ["speaker_entities", "tv_entities"], say: around("Turns off ", "the speakers and TVs", " when nobody is there.") },
  area_climate: { inputs: ["climate_entities"], say: around("Sets ", "the thermostats", " by the schedule, open windows and whether someone is there.") },
  bathroom_fan: { inputs: ["fan_entities"], say: around("Runs ", "the fan", " while the air is humid.") },
  exterior_lights: {
    inputs: ["light_target"],
    say: around("Turns ", "the outdoor lights", " on at sunset and off later, and on again for motion or an arrival."),
  },
  left_open: { inputs: ["door_entities", "window_entities"], say: around("Tells you when ", "a door or window", " is left open.") },
  appliance_done: { inputs: ["power_entities"], say: around("Tells you when the appliance on ", "a power sensor", " has finished.") },
  announce: { inputs: [], say: fixed("Speaks a message in the rooms where someone is awake.") },
  leak_alert: { inputs: ["leak_entities"], say: around("Warns you when ", "a water sensor", " gets wet.") },
  covers_sun: { inputs: ["cover_entities"], say: around("Closes ", "the covers", " against the sun and opens them in the morning.") },
  battery_low: { inputs: [], say: fixed("Sends you a daily list of low batteries.") },
  unavailable_watch: { inputs: [], say: fixed("Warns you when something Taxis relies on stops reporting.") },
  house_presence: { inputs: ["away_entity"], say: around("Turns ", "away mode", " on when the house has been empty for a while.") },
  goodbye: { inputs: [], say: fixed("Turns off the lights and media and sets away mode when you leave.") },
};
