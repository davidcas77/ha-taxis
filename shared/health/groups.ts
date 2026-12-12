import { isSilentGroup } from "../entity-diagnosis.ts";
import { hasPendingChange, helperChangeInputs, planHelpers } from "../helpers.ts";
import { type HealthFinding } from "./types.ts";
import { plural, names, type Ctx } from "./context.ts";

// Report named missing or unavailable inputs even when a group still reports
// a value. Home Assistant can omit membership for an unavailable group.
export function groupChecks(c: Ctx): HealthFinding[] {
  const plan = new Map(
    planHelpers(c.h, c.inventory, c.naming, c.changes)
      .filter((r) => r.status === "update-members")
      .map((r) => [r.canonicalId, r]),
  );
  const out: HealthFinding[] = [];
  for (const e of Object.values(c.h.entities)) {
    if (e.disabled) continue;
    const members = [...new Set(e.members)];
    const missing = members.filter((id) => !Object.hasOwn(c.h.entities, id));
    const unavailable = members.filter((id) => {
      const member = Object.hasOwn(c.h.entities, id) ? c.h.entities[id] : undefined;
      return member?.state === "unavailable" && !member.disabled && !member.restored;
    });
    const silent = isSilentGroup(e);
    if (!missing.length && !unavailable.length && !silent) continue;
    const row = missing.length ? plan.get(e.entityId) : undefined;
    if (row && hasPendingChange(row, c.changes) && !unavailable.length) continue;
    const allMissing = missing.length === members.length;
    const title = silent
      ? `${e.name} is unavailable and its members can't be read`
      : missing.length && unavailable.length
        ? `${e.name} has missing and unavailable members`
        : missing.length
          ? `${e.name} points at ${plural(missing.length, "entity", "entities")} that ${missing.length === 1 ? "doesn't" : "don't"} exist`
          : `${e.name} has ${plural(unavailable.length, "unavailable member", "unavailable members")}`;
    const detail = silent
      ? "Home Assistant did not provide a member list. Open the helper in Home Assistant to verify its configuration and input states."
      : [
          unavailable.length && (e.state === "on" || e.state === "off") ? `The group currently reports ${e.state}.` : "",
          missing.length
            ? `${names(missing)} ${missing.length === 1 ? "is" : "are"} not in Home Assistant${allMissing ? ", so nothing in the group works" : unavailable.length ? "" : `, so the group follows ${plural(members.length - missing.length, "entity", "entities")} only`}.`
            : "",
          unavailable.length
            ? `${names(unavailable)} ${unavailable.length === 1 ? "exists but reports" : "exist but report"} unavailable. Check the original inputs and their integration.`
            : "",
          row ? `Taxis can give it the ${plural(row.sources.length, "entity", "entities")} the area counts now.` : "",
        ]
          .filter(Boolean)
          .join(" ");
    out.push({
      id: `groups:${e.entityId}`,
      check: "groups",
      severity: "warning",
      area: e.areaId ?? undefined,
      entity: e.entityId,
      entities: [e.entityId, ...missing, ...unavailable],
      title,
      detail,
      fix:
        row && !hasPendingChange(row, c.changes)
          ? { kind: "changes", label: "Fix in Taxis: use the area's current ones", inputs: helperChangeInputs(row) }
          : missing.length && !row
            ? { kind: "link", label: "Fix in Taxis", to: { page: "parameters", tab: "helpers" } }
            : undefined,
    });
  }
  return out;
}
