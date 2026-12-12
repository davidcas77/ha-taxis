import { ENTITY_ID_RE } from "./changes.ts";
import { onCameraDevice } from "./inventory.ts";
import { isHelperEntity } from "./roles.ts";
import type { EntityItem, Hierarchy } from "./types.ts";

export const ROOM_WALKTHROUGH_MINUTES = 10;
export const MAX_ROOM_WALKTHROUGH_CHANNELS = 8;
export const MAX_ROOM_WALKTHROUGH_CHANGES = 3;

export type RoomWalkthroughKind = "motion" | "presence" | "contact" | "illuminance" | "light";
export type RoomWalkthroughValue = "on" | "off" | number;

export function validRoomWalkthroughId(id: string): boolean {
  return id.length <= 255 && ENTITY_ID_RE.test(id) && /^(?:binary_sensor|sensor|light)\./.test(id);
}

export function roomWalkthroughChannel(h: Hierarchy, areaId: string, item?: EntityItem): RoomWalkthroughKind | null {
  if (
    !Object.hasOwn(h.areas, areaId) ||
    !item?.inRegistry ||
    !item.platform ||
    !validRoomWalkthroughId(item.entityId) ||
    item.areaId !== areaId ||
    item.disabled ||
    item.hidden ||
    item.maintenance ||
    item.restored ||
    item.deviceClassOverride !== null ||
    isHelperEntity(item) ||
    onCameraDevice(h, item)
  )
    return null;
  if (item.deviceId && (!Object.hasOwn(h.devices, item.deviceId) || h.devices[item.deviceId].disabled || h.devices[item.deviceId].isService)) return null;

  if (item.domain === "light" && item.role === "light") return "light";
  if (item.domain === "sensor" && item.role === "illuminance" && item.deviceClass === "illuminance" && (item.unit === null || item.unit === "lx"))
    return "illuminance";
  if (item.domain !== "binary_sensor") return null;
  if (item.role === "motion" && item.deviceClass === "motion") return "motion";
  if (item.role === "presence" && (item.deviceClass === "presence" || item.deviceClass === "occupancy")) return "presence";
  if (item.role === "opening" && ["door", "window", "opening", "garage_door"].includes(item.deviceClass ?? "")) return "contact";
  return null;
}

export type RoomWalkthroughChange = { at: string; from: RoomWalkthroughValue; to: RoomWalkthroughValue };
export type RoomWalkthroughChannel = {
  entityId: string;
  kind: RoomWalkthroughKind;
  status: "changed" | "no-change" | "no-reliable-history";
  totalChanges: number;
  changes: RoomWalkthroughChange[];
  knownMs: number;
  hasGaps: boolean;
  currentUnavailable: boolean;
};
export type RoomWalkthroughObservation = { kind: "history-unavailable" | "history-limited" } | { kind: "observed"; channels: RoomWalkthroughChannel[] };

export type RoomWalkthroughResponse = { ok: false; error: string } | { ok: true; from: string; until: string; observation: RoomWalkthroughObservation };
