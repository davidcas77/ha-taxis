export type NightRouteDraftInput = {
  source: "revision checked" | "file import";
  coverage: "possible overlap" | "incomplete" | "none reported";
  motionLinked: boolean;
  illuminanceLinked: boolean;
};

export const DRAFT_TESTS = ["night entry", "door already open", "manual override", "stale reading"] as const;
export type NightRouteDraftTest = (typeof DRAFT_TESTS)[number];
export type NightRouteDraftStrategy = "compare existing rule" | "verify coverage" | "simulate candidate";
export type NightRouteDraft = {
  strategy: NightRouteDraftStrategy;
  windowSeconds: 10 | 20 | 30;
  luxThreshold: 10 | 20 | 30;
  tests: NightRouteDraftTest[];
};
type DraftUnavailable = "setup" | "unpriced" | "cap" | "limited" | "unavailable";
export type NightRouteDraftResponse =
  { ok: true; status: "drafted"; draft: NightRouteDraft; cached: boolean } | { ok: true; status: DraftUnavailable } | { ok: false; error: string };
