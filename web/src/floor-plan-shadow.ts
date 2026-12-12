import { DEFAULT_NIGHT_ROUTE, type NightRouteLimits, type NightRoutePolicy } from "./floor-plan-night-route-yaml.ts";

export type ShadowPlanStatus = "file" | "current" | "stale" | "unavailable";
export type RuleCoverage = "unchecked" | "unknown" | "possible overlap" | "none reported";
export type ShadowInputs = {
  entry: "recently opened" | "already open" | "closed" | "unknown";
  elapsedSeconds: number;
  motion: boolean | null;
  lux: number | null;
  night: boolean | null;
  paused: boolean | null;
  mainLightOn: boolean | null;
  stripOn?: boolean | null;
  stale?: boolean;
};

const normal: ShadowInputs = { entry: "recently opened", elapsedSeconds: 14, motion: true, lux: 16, night: true, paused: false, mainLightOn: false };
export const nightRouteCases = {
  "night entry": { label: "Door opened, then motion in the dark", input: normal },
  "door already open": { label: "Door already open, then motion in the dark", input: { ...normal, entry: "already open", elapsedSeconds: 120 } },
  "door only": { label: "Door contact only", input: { ...normal, motion: false } },
  "late motion": { label: "Motion 45 seconds after opening", input: { ...normal, elapsedSeconds: 45 } },
  "manual override": { label: "Main light manually on", input: { ...normal, mainLightOn: true } },
  paused: { label: "Automation paused", input: { ...normal, paused: true } },
  daytime: { label: "Daytime", input: { ...normal, night: false } },
  "too bright": { label: "Room already bright", input: { ...normal, lux: 40 } },
  "unknown illuminance": { label: "Illuminance unavailable", input: { ...normal, lux: null } },
  "unknown motion": { label: "Motion unavailable", input: { ...normal, motion: null } },
  "unknown manual override": { label: "Manual override state unknown", input: { ...normal, mainLightOn: null } },
  "strip already on": { label: "Strip already on", input: { ...normal, stripOn: true } },
  "unknown strip state": { label: "Strip state unknown", input: { ...normal, stripOn: null } },
  "stale reading": { label: "Stale sensor reading", input: { ...normal, stale: true } },
} satisfies Record<string, { label: string; input: ShadowInputs }>;

export function evaluateNightRoute(
  status: ShadowPlanStatus,
  linked: boolean,
  coverage: RuleCoverage,
  input: ShadowInputs,
  {
    windowSeconds,
    luxThreshold,
    allowAlreadyOpen = DEFAULT_NIGHT_ROUTE.allowAlreadyOpen,
  }: NightRouteLimits & Partial<Pick<NightRoutePolicy, "allowAlreadyOpen">> = DEFAULT_NIGHT_ROUTE,
) {
  const wait = (reason: string) => ({ result: "No action" as const, reason });
  if (status === "stale" || status === "unavailable") return wait("Verify the plan revision before reviewing a route with this drawing.");
  if (!linked) return wait("Verify two linked rooms and choose the door contact, strip, motion, illuminance, main light and pause helper.");
  if (input.paused === true) return wait("The pause control is active.");
  if (input.mainLightOn === true) return wait("The main light is already on. Preserve the manual choice.");
  if (input.stripOn === true) return wait("The strip is already on.");
  if (input.stale) return wait("At least one signal is stale. Keep the existing lighting state.");
  if (input.night === false) return wait("The night window is closed.");
  if ([input.paused, input.mainLightOn, input.night, input.motion, input.lux, input.stripOn].some((value) => value === null) || input.entry === "unknown")
    return wait("A required signal is unknown. Keep the existing lighting state.");
  if (!input.motion || input.entry === "closed") return wait("The route needs motion in the destination and an open door.");
  if (!Number.isFinite(input.elapsedSeconds) || input.elapsedSeconds < 0) return wait("The door opening time is unknown.");
  if (input.entry === "already open" && !allowAlreadyOpen) return wait("The selected policy requires a recent door opening.");
  if (input.entry === "already open" && input.elapsedSeconds <= windowSeconds) return wait("This case needs a verified opening event within the entry window.");
  if (input.entry === "recently opened" && input.elapsedSeconds > windowSeconds && !allowAlreadyOpen)
    return wait(`Motion arrived outside the ${windowSeconds}-second entry window.`);
  if (input.lux === null || !Number.isFinite(input.lux) || input.lux < 0 || input.lux >= luxThreshold)
    return wait(`The simulated route requires a valid reading below ${luxThreshold} lx.`);
  if (coverage === "possible overlap")
    return {
      result: "Compare existing rule" as const,
      reason: "This scenario would request the strip. Review or reuse the existing controller before changing the route.",
    };
  if (coverage === "unknown" || coverage === "unchecked")
    return { result: "Review existing rules" as const, reason: "This scenario would request the strip. Controller coverage is unresolved." };
  return {
    result: "Would turn on the strip" as const,
    reason: "The simulated route conditions passed. Review any indirect or unreadable controllers before changing behavior.",
  };
}
