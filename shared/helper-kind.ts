// What a helper is, in plain words, from its platform, domain, device class and
// the domains of its members. Pure; nothing is read from its name.
import type { EntityItem } from "./types.ts";

export type HelperKind = {
  // "Light group · 10 lights", "Toggle".
  label: string;
  // What its members are called; null when it lists none or isn't a group.
  members: { one: string; many: string } | null;
  // Only what follows from being a light or switch group. No any/all rule is read.
  means: string | null;
};

const OWN: Record<string, string> = {
  input_boolean: "Toggle",
  input_number: "Number",
  input_select: "Dropdown",
  input_text: "Text",
  input_datetime: "Date and time",
  input_button: "Button",
  counter: "Counter",
  timer: "Timer",
  schedule: "Schedule",
};

const PLATFORMS: Record<string, string> = {
  min_max: "Combined sensor (min/max/mean)",
  derivative: "Rate of change sensor",
  utility_meter: "Utility meter",
  threshold: "Threshold sensor",
  trend: "Trend sensor",
  integration: "Running total sensor (integral)",
  statistics: "Statistics sensor",
  tod: "Time of day sensor",
  filter: "Filtered sensor",
  history_stats: "History statistics sensor",
  random: "Random value",
  mold_indicator: "Mould indicator",
};

// [the group's name, one member, several members]
const GROUPS: Record<string, [string, string, string]> = {
  light: ["Light group", "light", "lights"],
  switch: ["Switch group", "switch", "switches"],
  fan: ["Fan group", "fan", "fans"],
  cover: ["Cover group", "cover", "covers"],
  lock: ["Lock group", "lock", "locks"],
  media_player: ["Media player group", "player", "players"],
  binary_sensor: ["Sensor group", "sensor", "sensors"],
  sensor: ["Combined sensor", "sensor", "sensors"],
  event: ["Event group", "event", "events"],
  button: ["Button group", "button", "buttons"],
  notify: ["Notification group", "target", "targets"],
  valve: ["Valve group", "valve", "valves"],
};
const BINARY_GROUPS: Record<string, string> = {
  motion: "Motion group",
  occupancy: "Occupancy group",
  presence: "Presence group",
  door: "Door group",
  window: "Window group",
  opening: "Opening group",
};

const domainWords = (domain: string) => domain.replaceAll("_", " ");

// `exists` says whether Home Assistant still has a member.
export function helperKind(
  entity: Pick<EntityItem, "domain" | "platform" | "deviceClass" | "members">,
  exists: (id: string) => boolean = () => true,
): HelperKind {
  const { domain, platform, deviceClass, members } = entity;
  const plain = (label: string): HelperKind => ({ label, members: null, means: null });
  if (platform === "template") return plain(`Template ${domainWords(domain)}`);
  if (platform === "switch_as_x") return plain(`Switch shown as a ${domainWords(domain)}`);
  if (Object.hasOwn(PLATFORMS, platform)) return plain(PLATFORMS[platform]);
  if (platform !== "group" && Object.hasOwn(OWN, domain)) return plain(OWN[domain]);
  if (platform !== "group" && !members.length) return plain("Helper");

  const own = new Set(members.map((id) => id.split(".")[0]));
  const of = Object.hasOwn(GROUPS, domain) ? domain : own.size === 1 ? [...own][0] : "";
  const [name, one, many] = Object.hasOwn(GROUPS, of) ? GROUPS[of] : ["Group", "member", "members"];
  const label = domain === "binary_sensor" && deviceClass && Object.hasOwn(BINARY_GROUPS, deviceClass) ? BINARY_GROUPS[deviceClass] : name;
  const count = members.length;
  const does = (domain === "light" || domain === "switch") && count > 0;
  const found = members.filter(exists).length;
  const gone = count - found;
  const same = !found ? "" : `Turning it on or off does the same to ${found === 1 ? `its ${one}` : found === 2 ? `both ${many}` : `all ${found} ${many}`}.`;
  const missing = !gone ? "" : `${gone} listed ${gone === 1 ? `${one} is` : `${many} are`} missing.`;
  return {
    label: count ? `${label} · ${count} ${count === 1 ? one : many}` : label,
    members: { one, many },
    means: does ? [same, missing].filter(Boolean).join(" ") : null,
  };
}
