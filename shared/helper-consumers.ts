export type HelperRuleStatus = "enabled" | "off" | "disabled" | "unavailable" | "unknown" | "running" | "idle";

export type HelperRuleReference = {
  entityId: string;
  kind: "automation" | "script";
  name: string;
  status: HelperRuleStatus;
};

export type HelperConsumersResponse =
  { ok: true; checkedAt: string; scanned: number; unreadable: number; matched: number; rules: HelperRuleReference[] } | { ok: false; error: string };
