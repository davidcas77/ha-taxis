import type { HealthCheck, HealthFinding, HealthReferenceRole } from "./health.ts";
import { organizeEntityType } from "./organize.ts";
import type { Hierarchy } from "./types.ts";

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

const priorityChecks = [
  "references",
  "conditions",
  "automation-ids",
  "automation-startup",
  "groups",
  "unavailable",
  "automation-conflicts",
  "away-people",
  "climate",
] as const satisfies readonly HealthCheck[];

const nextStep: Partial<Record<HealthCheck, string>> = {
  references: "Check what each affected rule expects. Verify the replacement in Home Assistant before changing any references.",
  conditions: "Open the affected rule and check the condition against the signal or range it should use.",
  "automation-ids": "Compare the affected rules and confirm which one owns the ID before editing it.",
  "automation-startup": "Review what this rule does when Home Assistant starts and confirm that the behavior is intentional.",
  groups: "Verify the configured members and their states. Check which rules use the helper before changing it.",
  unavailable: "Check whether the device or integration is online, then confirm that the affected entities report again.",
  "automation-conflicts": "Compare the triggers, conditions and opposite actions before changing either rule.",
  "away-people": "Check who the rule should follow and which presence sources it uses.",
  climate: "Check the reported climate control or the rules that can change it.",
};

export type HomeDiagnosis = {
  id: string;
  title: string;
  next: string;
  check: HealthCheck;
  severity: Exclude<HealthFinding["severity"], "info">;
  findings: HealthFinding[];
  missingEntity?: string;
};

const priority = (check: HealthCheck) => priorityChecks.findIndex((value) => value === check);

const referenceKind = (id: string) => {
  const domain = id.split(".")[0];
  switch (domain) {
    case "sensor":
    case "binary_sensor":
      return "sensor";
    case "light":
      return "light";
    case "switch":
      return "switch";
    case "event":
      return "event entity";
    case "script":
      return "script";
    case "scene":
      return "scene";
    default:
      return "entity";
  }
};

function missingReferenceCopy(entityId: string, findings: readonly HealthFinding[]) {
  const kind = referenceKind(entityId);
  const items = new Map(findings.flatMap(({ item }) => (item ? [[`${item.kind}:${item.id}`, item] as const] : [])));
  const lead = items.values().next().value;
  const more = items.size - 1;
  const subject = lead?.name ? `${lead.name}${more > 0 ? ` and ${more} other${more === 1 ? "" : "s"}` : ""}` : "";
  const rolesOf = (finding: HealthFinding): HealthReferenceRole[] =>
    finding.check === "conditions" ? ["condition"] : (finding.referenceRoles?.[entityId] ?? []);
  const allHaveRole = (role: HealthReferenceRole) => findings.every((finding) => rolesOf(finding).includes(role));
  const conditioned = allHaveRole("condition");
  const trigger = allHaveRole("trigger");
  const target = allHaveRole("target");
  if (conditioned && findings.every(({ check }) => check === "conditions")) {
    return { title: subject ? `${subject} cannot pass a condition` : "A condition cannot pass", next: `Verify which ${kind} the condition should check.` };
  }
  if (trigger) {
    return {
      title: subject ? `${subject} ${more > 0 ? "have" : "has"} a missing trigger` : "Missing trigger",
      next: `Verify which ${kind} should start the affected automation${more > 0 ? "s" : ""}.`,
    };
  }
  if (target) {
    return {
      title: subject ? `${subject} ${more > 0 ? "have" : "has"} a missing ${kind} target` : `Missing ${kind} target`,
      next: `Verify which ${kind} the affected action should control.`,
    };
  }
  return {
    title: subject ? `${subject} ${more > 0 ? "use" : "uses"} a missing ${kind}` : `Missing ${kind} reference`,
    next: `Verify the intended ${kind} in Home Assistant before changing the affected references.`,
  };
}

export function groupHomeHealth(findings: readonly HealthFinding[]): HomeDiagnosis[] {
  const causes = new Map<string, { findings: HealthFinding[]; missingEntity?: string }>();
  for (const finding of findings) {
    if (finding.severity === "info" || priority(finding.check) === -1) continue;
    const missingIds =
      finding.check === "references" || finding.check === "conditions" ? [...new Set(finding.entities ?? (finding.entity ? [finding.entity] : []))] : [];
    if (missingIds.length > 0) {
      for (const entity of missingIds) {
        const key = `missing:${entity}`;
        const cause = causes.get(key) ?? { findings: [], missingEntity: entity };
        cause.findings.push(finding);
        causes.set(key, cause);
      }
    } else {
      causes.set(finding.id, { findings: [finding] });
    }
  }
  const bySeverity = (a: Pick<HealthFinding, "severity">, b: Pick<HealthFinding, "severity">) =>
    Number(b.severity === "error") - Number(a.severity === "error");
  return [...causes]
    .map(([id, { findings: affected, missingEntity }]): HomeDiagnosis => {
      const sorted = affected.sort((a, b) => bySeverity(a, b) || priority(a.check) - priority(b.check) || collator.compare(a.title, b.title));
      const lead = sorted[0];
      const copy = missingEntity
        ? missingReferenceCopy(missingEntity, sorted)
        : { title: lead.title, next: nextStep[lead.check] ?? "Review the evidence in Health." };
      return {
        id,
        ...copy,
        check: lead.check,
        severity: lead.severity === "error" ? "error" : "warning",
        findings: sorted,
        missingEntity,
      };
    })
    .sort((a, b) => bySeverity(a, b) || priority(a.check) - priority(b.check) || b.findings.length - a.findings.length || collator.compare(a.title, b.title));
}

export type HomeAnalysisSettingsResponse = { ok: true; enabled: boolean } | { ok: false; error: string };
export type HomeAnalysisResponse =
  | { ok: true; status: "ranked"; candidateIds: string[]; order: number[]; rankedAt: string; cached: boolean }
  | { ok: true; status: "off" | "insufficient" | "unpriced" | "cap" | "unchanged" | "limited" | "stale" | "unavailable" | "setup" }
  | { ok: false; error: string };

export const HOME_ANALYSIS_CASES = 8;
export const HOME_ANALYSIS_FRESH_MS = 5 * 60 * 1000;

export function homeDiagnosisLinks(h: Hierarchy, issue: Pick<HomeDiagnosis, "findings">) {
  const areas = new Set<string>();
  const helpers = new Set<string>();
  for (const finding of issue.findings) {
    if (finding.area && Object.hasOwn(h.areas, finding.area)) areas.add(finding.area);
    for (const id of new Set([...(finding.entities ?? []), finding.entity, finding.item?.entityId])) {
      if (!id || !Object.hasOwn(h.entities, id)) continue;
      const entity = h.entities[id];
      if (entity.areaId && Object.hasOwn(h.areas, entity.areaId)) areas.add(entity.areaId);
      if (organizeEntityType(entity) === "helpers") helpers.add(id);
    }
  }
  return { areas: [...areas].sort(), helpers: [...helpers].sort() };
}

// The returned positions apply only to the same batch. The deterministic
// severity order and all cases outside the batch remain authoritative.
export function orderHomeDiagnosis(issues: HomeDiagnosis[], analysis: HomeAnalysisResponse | null): HomeDiagnosis[] {
  if (!analysis?.ok || analysis.status !== "ranked") return issues;
  const batch = issues.slice(0, HOME_ANALYSIS_CASES);
  const valid =
    analysis.candidateIds.length === batch.length &&
    batch.every(({ id }, index) => id === analysis.candidateIds[index]) &&
    analysis.order.length === batch.length &&
    new Set(analysis.order).size === batch.length &&
    analysis.order.every((index) => Number.isInteger(index) && index >= 0 && index < batch.length);
  if (!valid) return issues;
  const ranked = analysis.order.map((index) => batch[index]);
  return [...ranked.filter(({ severity }) => severity === "error"), ...ranked.filter(({ severity }) => severity === "warning"), ...issues.slice(batch.length)];
}
