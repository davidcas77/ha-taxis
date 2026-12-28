import type { HealthFinding, Severity } from "../../shared/health.ts";
import { groupHomeHealth, type HomeDiagnosis } from "../../shared/home-analysis.ts";

export const HEALTH_SEVERITY_RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

export type FindingRow = HealthFinding & { related?: readonly HealthFinding[] };

export function homeAssistantFindingPath(item: NonNullable<HealthFinding["item"]>): string | null {
  if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(item.id)) return null;
  return item.kind === "dashboard" ? `/${item.id}` : `/config/${item.kind}/edit/${item.id}`;
}

export function groupMissingReferences(findings: readonly HealthFinding[]): FindingRow[] {
  const byEntity = new Map<string, HealthFinding[]>();
  for (const finding of findings) {
    if (finding.check !== "references" || !finding.item) continue;
    const entities = finding.entities ?? (finding.entity ? [finding.entity] : []);
    for (const entity of new Set(entities)) {
      const related = byEntity.get(entity) ?? [];
      related.push(finding);
      byEntity.set(entity, related);
    }
  }

  const grouped = new Set<string>();
  const rows: FindingRow[] = [];
  for (const [entity, related] of byEntity) {
    if (related.length < 2) continue;
    let severity = related[0].severity;
    for (const finding of related) {
      grouped.add(finding.id);
      if (HEALTH_SEVERITY_RANK[finding.severity] < HEALTH_SEVERITY_RANK[severity]) severity = finding.severity;
    }
    rows.push({
      id: `missing-reference:${entity}`,
      check: "references",
      severity,
      entity,
      title: `Missing ${entity}`,
      detail:
        "Taxis could not find this entity in the Home Assistant registry or current states. If it was renamed, update the reference in each affected item. If the device or integration was removed, restore it or remove the references, then run the checks again.",
      related,
    });
  }
  return [...rows, ...findings.filter((finding) => !grouped.has(finding.id))];
}

// The row of the Health table that shows an Overview issue.
export function healthRowId(findings: readonly HealthFinding[], issue: Pick<HomeDiagnosis, "findings" | "missingEntity">): string | null {
  const rows = groupMissingReferences(findings);
  const group = rows.find((row) => row.related && row.entity === issue.missingEntity);
  if (group) return group.id;
  for (const { id } of issue.findings) {
    const row = rows.find((entry) => entry.id === id || entry.related?.some((finding) => finding.id === id));
    if (row) return row.id;
  }
  return null;
}

// The next steps a row shows. A group speaks for its own entity and for those without a group of their own;
// a single finding for each entity it names.
export function rowNextSteps(row: FindingRow, rows: readonly FindingRow[]): string[] {
  const grouped = new Set(rows.flatMap((entry) => (entry.related && entry.entity ? [entry.entity] : [])));
  const steps = groupHomeHealth(row.related ?? [row])
    .filter(({ missingEntity }) => !row.related || missingEntity === row.entity || !grouped.has(missingEntity ?? ""))
    .map((entry) => entry.next);
  return [...new Set(steps)];
}
