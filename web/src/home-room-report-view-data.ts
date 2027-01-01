import type { HomeRoomReport, RoomReportHelper, RoomReportIssue } from "../../shared/home-room-report.ts";
import type { IntegrationIncidentEvidence } from "./integration-incidents.ts";
import { tableTextMatches } from "./table-search.ts";

export type ReportRoom = HomeRoomReport["rooms"][number];
export type ReportFilter = "all" | ReportRoom["priority"];

export const reportPriorities = {
  attention: { label: "Equipment issue", tone: "warn" },
  review: { label: "Review suggested", tone: "info" },
  ready: { label: "Equipment reporting", tone: "ok" },
  "no-evidence": { label: "Limited evidence", tone: "muted" },
} as const satisfies Record<ReportRoom["priority"], { label: string; tone: string }>;

export const reportHelperLabels: Record<RoomReportHelper["status"], string> = {
  ready: "Ready",
  queued: "Changes queued",
  create: "Missing for this outcome",
  adopt: "Compare existing helper",
  "update-members": "Review membership",
  conflict: "Resolve conflict",
  unavailable: "Unavailable",
  unverified: "Check the helper state",
};

export const countLabel = (count: number, singular: string, plural = `${singular}s`) => `${count} ${count === 1 ? singular : plural}`;

export type ReportReadState = {
  loading: boolean;
  stale: boolean;
  settingsReady: boolean;
  readingGuide: boolean;
  guideFailed: boolean;
  readingRecipes: boolean;
  recipesFailed: boolean;
  recipesUnverified: boolean;
};

export function reportIntegrationEvidence({ incidents, missingEntryCount }: IntegrationIncidentEvidence, hasEntries: boolean) {
  const first = incidents[0];
  return {
    status: !first
      ? null
      : incidents.length === 1
        ? `${first.entry.title} · ${first.status}`
        : `${incidents.length} integration entries reported setup retries or failures.`,
    coverage: !hasEntries ? "No integration status was returned." : missingEntryCount > 0 ? "Some linked integration statuses are missing." : null,
  };
}

export function reportNotes(report: HomeRoomReport, read: ReportReadState, areaChanges: boolean) {
  const { assessed, areas, pendingChanges } = report.coverage;
  return [
    read.loading ? { kind: "status", text: "Refreshing Home Assistant. The report shows the previous read." } : null,
    read.stale ? { kind: "warning", text: "The latest data read failed. Some evidence may be out of date." } : null,
    !read.settingsReady ? { kind: "status", text: "Saved equipment settings are incomplete. Check the report again after they load." } : null,
    read.readingGuide ? { kind: "status", text: "Reading saved room decisions." } : null,
    read.guideFailed ? { kind: "warning", text: "Saved room decisions could not be read.", retry: "guide" } : null,
    read.readingRecipes ? { kind: "status", text: "Reading automation installation status." } : null,
    read.recipesFailed ? { kind: "warning", text: "Automation installation could not be read.", retry: "recipes" } : null,
    read.recipesUnverified ? { kind: "warning", text: "Automation installation could not be matched to this Home Assistant read.", retry: "recipes" } : null,
    !read.readingGuide && !read.readingRecipes && assessed < areas
      ? { kind: "status", text: "Some room outcomes could not be assessed. Equipment details are still available." }
      : null,
    pendingChanges > 0
      ? {
          kind: "warning",
          text: `This report includes a preview of ${countLabel(pendingChanges, "queued change")}. Review Changes before relying on affected evidence.`,
        }
      : null,
    areaChanges
      ? { kind: "warning", text: "Pending area edits can affect room references. Use the room key shown in Ask Taxis when reading its advice." }
      : null,
  ].filter((note) => note !== null);
}

export function filterReportRooms(rooms: readonly ReportRoom[], filter: ReportFilter, query: string) {
  return rooms.filter((room) => {
    if (filter !== "all" && room.priority !== filter) return false;
    if (!query.trim()) return true;
    return tableTextMatches(
      [
        room.name,
        room.floor ?? "No floor",
        `Room ${room.ref}`,
        reportPriorities[room.priority].label,
        ...room.issues.flatMap(({ label, detail, entityIds }) => [label, detail, ...entityIds]),
        ...room.outcomes.map(({ label }) => label),
        ...room.helpers.flatMap(({ label, entityId }) => [label, entityId]),
      ],
      query,
    );
  });
}

export function equipmentTotals(equipment: ReportRoom["equipment"]) {
  return [
    { count: equipment.devices, label: equipment.devices === 1 ? "Registered device" : "Registered devices" },
    { count: equipment.sensors, label: equipment.sensors === 1 ? "Sensor" : "Sensors" },
    { count: equipment.lights, label: equipment.lights === 1 ? "Light" : "Lights" },
    { count: equipment.assigned, label: equipment.assigned === 1 ? "Assigned equipment entity" : "Assigned equipment entities" },
  ];
}

export function equipmentReadings(equipment: ReportRoom["equipment"]) {
  return [
    { count: equipment.reporting, label: "Reporting" },
    { count: equipment.unavailable, label: "Unavailable" },
    { count: equipment.disabled, label: "Disabled" },
    { count: equipment.restored, label: "Restored" },
    { count: equipment.unverified, label: "Unverified" },
    { count: equipment.excluded, label: "Excluded" },
    { count: equipment.queued, label: "Queued" },
  ];
}

// Home Assistant names can include line breaks and terminal or directional controls.
// Keep each external value on its own physical line in the UTF-8 text report.
function safeLine(value: string) {
  return value.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]+/gu, " ").trim();
}

function issueLines(issue: RoomReportIssue) {
  return [
    `- ${safeLine(issue.label)} — ${safeLine(issue.detail)}`,
    ...(issue.entityIds.length > 0 ? [`  Entities: ${issue.entityIds.map(safeLine).join(", ")}`] : []),
    `  Next: ${safeLine(issue.next.label)}`,
  ];
}

export function homeRoomReportText(report: HomeRoomReport, fetchedAt: string, read: ReportReadState, areaChanges: boolean) {
  const { assessed, areas, unassigned } = report.coverage;
  const timestamp = new Date(fetchedAt);
  return [
    "Taxis whole-home room report",
    Number.isFinite(timestamp.getTime()) ? `Home Assistant read: ${timestamp.toISOString()}` : "Home Assistant read time unavailable",
    `${assessed} of ${areas} rooms assessed · ${countLabel(unassigned, "unassigned entity", "unassigned entities")}`,
    "Contains local room and entity names. Room references belong to this report snapshot.",
    "Outcome counts describe equipment prerequisites. Check saved automations and run room tests in Taxis.",
    ...reportNotes(report, read, areaChanges).map(({ text }) => text),
    ...report.rooms.flatMap((room) => [
      "",
      `Room ${room.ref} — ${safeLine(room.name)} (${safeLine(room.floor ?? "No floor")})`,
      `Status: ${reportPriorities[room.priority].label}`,
      `Equipment: ${equipmentTotals(room.equipment)
        .map(({ count, label }) => `${count} ${label.toLowerCase()}`)
        .join(" · ")}`,
      ...(room.equipment.assigned > 0
        ? [
            `Readings: ${equipmentReadings(room.equipment)
              .filter(({ count }) => count > 0)
              .map(({ count, label }) => `${count} ${label.toLowerCase()}`)
              .join(" · ")}`,
          ]
        : []),
      ...(room.next ? [`Suggested next step: ${safeLine(room.next.label)}`] : []),
      ...room.issues.flatMap(issueLines),
      ...room.outcomes.map(
        ({ label, reporting, required, selected }) =>
          `Outcome: ${safeLine(label)} — ${reporting}/${required} requirements have reporting sources${selected ? " · Saved goal" : ""}`,
      ),
      ...room.helpers.map(
        ({ label, entityId, existingEntityId, status, reason, next }) =>
          `Helper: ${safeLine(label)} (${safeLine(entityId)}) — ${reportHelperLabels[status]}. ${safeLine(reason)}${existingEntityId && existingEntityId !== entityId ? ` Existing entity: ${safeLine(existingEntityId)}.` : ""} Next: ${safeLine(next.label)}`,
      ),
    ]),
    "",
  ].join("\n");
}
