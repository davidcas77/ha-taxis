import type { MotionGroupObservationResponse } from "../../shared/motion-group-observation.ts";
import { call } from "./api.ts";

export function readMotionGroupObservation(groupId: string, from?: string): Promise<MotionGroupObservationResponse> {
  const query = from ? `?${new URLSearchParams({ from })}` : "";
  return call(`api/health/motion-group-observation/${encodeURIComponent(groupId)}${query}`);
}
