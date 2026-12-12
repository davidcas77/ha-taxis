import type { HelperRow } from "../../shared/helpers.ts";
import { organizeEntityType } from "../../shared/organize.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";

export type HelperMember = {
  id: string;
  entity: EntityItem | undefined;
  state: "Missing" | "Unavailable" | "Disabled" | "No usable state" | "Reporting";
};

export function helperInput(h: Hierarchy, id: string): HelperMember {
  const entity = Object.hasOwn(h.entities, id) ? h.entities[id] : undefined;
  const state = !entity
    ? "Missing"
    : entity.disabled
      ? "Disabled"
      : entity.state === "unavailable" && !entity.restored
        ? "Unavailable"
        : entity.restored || !entity.state || entity.state === "unknown"
          ? "No usable state"
          : "Reporting";
  return { id, entity, state };
}

export function helperEvidence(h: Hierarchy, helper: EntityItem) {
  const members = [...new Set(helper.members)].map((id) => helperInput(h, id));
  const consumers = Object.values(h.entities)
    .filter((entity) => entity.entityId !== helper.entityId && entity.members.includes(helper.entityId) && organizeEntityType(entity) === "helpers")
    .sort((a, b) => a.name.localeCompare(b.name) || a.entityId.localeCompare(b.entityId));
  const membershipUnknown = members.length === 0 && ["group", "min_max", "template"].includes(helper.platform);
  return { members, consumers, membershipUnknown };
}

export function helperPurpose(row: Pick<HelperRow, "key" | "level" | "sources">): string {
  const purpose: Record<HelperRow["key"], string> = {
    lights: "Control these lights through one target. Review the members before using it for a whole-room action or a smaller night route.",
    motion: "Give a rule one movement signal. Check whether it should activate on any member or only when all members report motion.",
    presence: "Give occupancy one combined presence signal. Check where each input detects a person before using it to hold occupancy.",
    door: "Give an automation a combined signal for the chosen doors. Individual contacts can still identify which opening changed.",
    window: "Give an automation a combined signal for the chosen windows. Verify which openings the contacts actually represent.",
    temperature: "Summarize selected temperature readings for the room. Check which readings and aggregation should represent it.",
    humidity: "Give ventilation one humidity reading from the chosen sources. Verify that the reading represents the room.",
    illuminance: "Give a rule one light-level reading. Verify that the sources reflect the area where the rule will turn lights on.",
    media: "Control the chosen speakers and TVs through one target. Check which players should respond together.",
  };
  if (row.level !== "area") return `Control the ${row.level === "floor" ? "floor" : "house"} through the light groups listed as sources.`;
  if (row.sources.length === 1)
    return `This plan gives one source a shared ID for a recipe. A rule that only needs the original source can read it directly. ${purpose[row.key]}`;
  return purpose[row.key];
}
