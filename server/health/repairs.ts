import type { HaRepair, HealthRepairsResponse } from "../../shared/health.ts";
import type { AppContext } from "../context.ts";

const MAX_REPAIRS = 50;
const SEVERITY_RANK = { critical: 0, error: 1, warning: 2 } as const;
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const hasSeverity = (value: unknown): value is HaRepair["severity"] => typeof value === "string" && Object.hasOwn(SEVERITY_RANK, value);

// Home Assistant localizes each issue using the translation key and its
// placeholders. Keep only a plain label from the key and never pass through
// placeholders, issue IDs, URLs or dynamic issue data.
function safeKey(value: unknown, redact: AppContext["redact"]): string | null {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value) && redact(value) === value ? value : null;
}

function createdAt(value: unknown): string | null {
  const parsed = typeof value === "string" && value.length <= 40 ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

export async function listHealthRepairs(ha: Pick<NonNullable<AppContext["ha"]>, "command">, redact: AppContext["redact"]): Promise<HealthRepairsResponse> {
  let result: unknown;
  try {
    result = await ha.command<unknown>("repairs/list_issues");
  } catch (error) {
    const code = record(error) ? error.code : null;
    const message =
      code === "unauthorized" || code === "not_allowed" || code === "forbidden"
        ? "Home Assistant denied access to Repairs. Open Repairs in Home Assistant with an account that can view it."
        : code === "unknown_command"
          ? "This Home Assistant instance does not provide a Repairs list."
          : "Taxis could not read Home Assistant Repairs. Try again or open Repairs in Home Assistant.";
    return { ok: false, error: message };
  }
  if (!record(result) || !Array.isArray(result.issues)) return { ok: false, error: "Home Assistant returned an unreadable Repairs list." };

  const repairs: HaRepair[] = [];
  for (const issue of result.issues as unknown[]) {
    if (!record(issue) || issue.ignored === true || typeof issue.dismissed_version === "string" || !hasSeverity(issue.severity)) continue;
    const domain = safeKey(issue.domain, redact);
    if (!domain) continue;
    const translationKey = safeKey(issue.translation_key, redact);
    const label = translationKey?.replace(/_+/g, " ").trim();
    repairs.push({
      domain,
      title: label ? label[0].toUpperCase() + label.slice(1) : "Repair needed",
      severity: issue.severity,
      createdAt: createdAt(issue.created),
      fixable: issue.is_fixable === true,
    });
  }
  repairs.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  return { ok: true, repairs: repairs.slice(0, MAX_REPAIRS), total: repairs.length };
}
