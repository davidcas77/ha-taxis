import { ENTITY_ID_RE } from "./changes.ts";
import { onCameraDevice } from "./inventory.ts";
import { isHelperEntity } from "./roles.ts";
import type { EntityItem, Hierarchy } from "./types.ts";

export const MAX_FLOOR_PLAN_LINK_HISTORY_CHANNELS = 64;
export type FloorPlanHistoryKind = "light" | "switch" | "motion" | "presence" | "contact" | "tilt";

export function validFloorPlanHistoryId(id: unknown): id is string {
  return typeof id === "string" && id.length <= 255 && ENTITY_ID_RE.test(id) && /^(?:binary_sensor|light|switch)\./.test(id);
}

export function floorPlanHistoryChannel(h: Hierarchy, item?: EntityItem): FloorPlanHistoryKind | null {
  if (
    !item?.inRegistry ||
    !item.platform ||
    !validFloorPlanHistoryId(item.entityId) ||
    !item.entityId.startsWith(item.domain + ".") ||
    (item.areaId !== null && !Object.hasOwn(h.areas, item.areaId)) ||
    item.disabled ||
    item.hidden ||
    item.maintenance ||
    item.restored ||
    item.deviceClassOverride !== null ||
    item.platform === "switch_as_x" ||
    isHelperEntity(item) ||
    onCameraDevice(h, item)
  )
    return null;
  if (item.deviceId && (!Object.hasOwn(h.devices, item.deviceId) || h.devices[item.deviceId].disabled || h.devices[item.deviceId].isService)) return null;

  if (item.domain === "light" && item.role === "light") return "light";
  if (item.domain === "switch" && item.role === "switch" && (item.deviceClass === null || item.deviceClass === "switch" || item.deviceClass === "outlet"))
    return "switch";
  if (item.domain !== "binary_sensor") return null;
  if (item.role === "motion" && item.deviceClass === "motion") return "motion";
  if (item.role === "presence" && (item.deviceClass === "presence" || item.deviceClass === "occupancy")) return "presence";
  if (item.role === "opening" && ["door", "window", "opening", "garage_door"].includes(item.deviceClass ?? "")) return "contact";
  if (item.deviceClass === "tilt") return "tilt";
  return null;
}

export type FloorPlanLinkHistoryChannel = {
  entityId: string;
  kind: FloorPlanHistoryKind | null;
  areaId: string | null;
  status: "changed" | "steady" | "no-data" | "unreadable" | "ineligible";
  changeCount: number;
  knownMs: number;
  hasGaps: boolean;
  currentUnavailable: boolean;
};

export type FloorPlanLinkHistoryResponse = { ok: false; error: string } | { ok: true; from: string; until: string; channels: FloorPlanLinkHistoryChannel[] };
