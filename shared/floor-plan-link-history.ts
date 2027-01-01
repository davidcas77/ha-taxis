import { ENTITY_ID_RE } from "./changes.ts";
import { onCameraDevice } from "./inventory.ts";
import { isHelperEntity } from "./roles.ts";
import type { EntityItem, Hierarchy } from "./types.ts";

export const MAX_FLOOR_PLAN_LINK_HISTORY_CHANNELS = 64;
export const MAX_FLOOR_PLAN_LINK_INTERRUPTION_SUMMARIES = 10;
export type FloorPlanHistoryKind = "light" | "switch" | "motion" | "presence" | "contact" | "tilt";
export type FloorPlanHistorySkipReason =
  | "missing"
  | "disabled"
  | "unregistered"
  | "unknown-integration"
  | "unclear-id"
  | "outside-domain"
  | "unclear-area"
  | "hidden"
  | "maintenance"
  | "restored"
  | "switch-wrapper"
  | "group"
  | "helper"
  | "camera-device"
  | "unknown-device"
  | "service-device"
  | "unverified-role";

const skip = (reason: FloorPlanHistorySkipReason) => ({ kind: null, reason });
const eligible = (kind: FloorPlanHistoryKind) => ({ kind, reason: null });
const validEntityId = (id: string) => id.length <= 255 && ENTITY_ID_RE.test(id);
const supportedDomain = (id: string) => /^(?:binary_sensor|light|switch)\./.test(id);

export function validFloorPlanHistoryId(id: unknown): id is string {
  return typeof id === "string" && validEntityId(id) && supportedDomain(id);
}

export function classifyFloorPlanHistoryChannel(h: Hierarchy, item?: EntityItem) {
  if (!item) return skip("missing");
  const device = item.deviceId && Object.hasOwn(h.devices, item.deviceId) ? h.devices[item.deviceId] : undefined;
  if (item.disabled || device?.disabled) return skip("disabled");
  if (!item.inRegistry) return skip("unregistered");
  if (!item.platform) return skip("unknown-integration");
  if (!validEntityId(item.entityId) || !item.entityId.startsWith(item.domain + ".")) return skip("unclear-id");
  if (item.platform === "switch_as_x") return skip("switch-wrapper");
  if (isHelperEntity(item)) return skip(item.platform === "group" || item.members.length ? "group" : "helper");
  if (!supportedDomain(item.entityId)) return skip("outside-domain");
  if (item.areaId !== null && !Object.hasOwn(h.areas, item.areaId)) return skip("unclear-area");
  if (item.hidden) return skip("hidden");
  if (item.maintenance) return skip("maintenance");
  if (item.restored) return skip("restored");
  if (onCameraDevice(h, item)) return skip("camera-device");
  if (item.deviceId && !device) return skip("unknown-device");
  if (device?.isService) return skip("service-device");

  if (item.domain === "light" && item.role === "light") return eligible("light");
  if (item.domain === "switch" && item.role === "switch" && (item.deviceClass === null || item.deviceClass === "switch" || item.deviceClass === "outlet"))
    return eligible("switch");
  if (item.domain !== "binary_sensor") return skip("unverified-role");
  if (item.role === "motion" && item.deviceClass === "motion") return eligible("motion");
  if (item.role === "presence" && (item.deviceClass === "presence" || item.deviceClass === "occupancy")) return eligible("presence");
  if (item.role === "opening" && ["door", "window", "opening", "garage_door"].includes(item.deviceClass ?? "")) return eligible("contact");
  if (item.deviceClass === "tilt") return eligible("tilt");
  return skip("unverified-role");
}

export function floorPlanHistoryChannel(h: Hierarchy, item?: EntityItem): FloorPlanHistoryKind | null {
  return classifyFloorPlanHistoryChannel(h, item).kind;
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

export type FloorPlanLinkInterruption = { at: string; channelCount: number; areaCount: number };
export type FloorPlanLinkInterruptions = { total: number; recent: FloorPlanLinkInterruption[] };

export type FloorPlanLinkHistoryResponse =
  { ok: false; error: string } | { ok: true; from: string; until: string; channels: FloorPlanLinkHistoryChannel[]; interruptions: FloorPlanLinkInterruptions };
