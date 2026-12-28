import type { HealthFinding } from "../../shared/health.ts";
import { ENTRY_FAILURES } from "../../shared/integration-failures.ts";
import type { ConfigEntryItem, EntityItem, Hierarchy } from "../../shared/types.ts";

export type IntegrationIncident = {
  entry: ConfigEntryItem;
  status: string;
  unavailable: EntityItem[];
  unverified: EntityItem[];
  roomIds: string[];
};

export type IntegrationIncidentEvidence = {
  incidents: IntegrationIncident[];
  missingEntryCount: number;
};

export const isSensor = ({ domain }: EntityItem) => domain === "sensor" || domain === "binary_sensor";

export function integrationIncidents(h: Hierarchy): IntegrationIncidentEvidence {
  const byEntry = new Map<string, IntegrationIncident>();
  for (const entry of Object.values(h.configEntries)) {
    if (entry.disabledBy || !Object.hasOwn(ENTRY_FAILURES, entry.state)) continue;
    byEntry.set(entry.id, { entry, status: ENTRY_FAILURES[entry.state as keyof typeof ENTRY_FAILURES], unavailable: [], unverified: [], roomIds: [] });
  }

  const missingEntries = new Set<string>();
  for (const entity of Object.values(h.entities)) {
    if (!entity.configEntryId || entity.disabled || (entity.deviceId && h.devices[entity.deviceId]?.disabled)) continue;
    if (!Object.hasOwn(h.configEntries, entity.configEntryId)) missingEntries.add(entity.configEntryId);
    const incident = byEntry.get(entity.configEntryId);
    if (!incident) continue;
    if (entity.restored || entity.state === null || entity.state === "unknown") incident.unverified.push(entity);
    else if (entity.state === "unavailable") incident.unavailable.push(entity);
  }

  const byName = (a: EntityItem, b: EntityItem) => a.name.localeCompare(b.name) || a.entityId.localeCompare(b.entityId);
  const incidents = [...byEntry.values()];
  for (const incident of incidents) {
    incident.unavailable.sort(byName);
    incident.unverified.sort(byName);
    incident.roomIds = [...new Set(incident.unavailable.flatMap(({ areaId }) => (areaId && Object.hasOwn(h.areas, areaId) ? [areaId] : [])))].sort(
      (a, b) => h.areas[a].name.localeCompare(h.areas[b].name) || a.localeCompare(b),
    );
  }
  incidents.sort((a, b) => b.unavailable.length - a.unavailable.length || a.entry.title.localeCompare(b.entry.title) || a.entry.id.localeCompare(b.entry.id));
  return { incidents, missingEntryCount: missingEntries.size };
}

// The outages that touch a room.
export const roomIncidents = (h: Hierarchy, areaId: string) =>
  integrationIncidents(h).incidents.filter(({ roomIds, unverified }) => roomIds.includes(areaId) || unverified.some((entity) => entity.areaId === areaId));

export function homeHealthWithoutIncidentDuplicates(
  findings: readonly HealthFinding[],
  incidents: readonly IntegrationIncident[],
  healthReadAt: string | undefined,
  inventoryReadAt: string,
): readonly HealthFinding[] {
  if (!healthReadAt || Date.parse(healthReadAt) !== Date.parse(inventoryReadAt) || incidents.length === 0) return findings;
  const byEntityId = new Map(incidents.flatMap(({ entry, unavailable }) => unavailable.map(({ entityId }) => [entityId, entry.id] as const)));
  return findings.filter((finding) => {
    if (finding.check !== "unavailable") return true;
    const ids = finding.entities ?? (finding.entity ? [finding.entity] : []);
    const entryId = byEntityId.get(ids[0]);
    return !entryId || ids.some((id) => byEntityId.get(id) !== entryId);
  });
}
