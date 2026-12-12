import { createHash } from "node:crypto";
import type { AssistantPreview } from "../../shared/assistant.ts";
import { buildHomeRoomReport, projectHomeRoomReport } from "../../shared/home-room-report.ts";
import type { Hierarchy } from "../../shared/types.ts";
import type { settingsStore } from "../settings.ts";

const MAX_ROOMS = 64;
const MAX_CONTEXT_CHARS = 24_000;

export function anonymousRoomReportContext(
  h: Hierarchy | null,
  settings: ReturnType<typeof settingsStore>,
  redact: (text: string) => string,
): AssistantPreview {
  if (!h) throw new Error("A Home Assistant snapshot is needed to prepare the room report.");
  const report = buildHomeRoomReport({
    h,
    inventory: settings.inventory(),
    naming: settings.naming(),
    parameters: settings.parameters(),
    guide: settings.guide(),
    installed: null,
    changes: [],
  });
  const projection = projectHomeRoomReport(report);
  const included = projection.rooms.slice(0, MAX_ROOMS);
  const { areas, assessed, unassigned } = projection.coverage;
  const coverage = { areas, assessed, unassigned, included: included.length, omitted: projection.rooms.length - included.length };
  const omissions = [
    "Only numbered rooms and structured equipment, goal, helper and issue summaries are shared. The local room key stays here.",
    "No names, Home Assistant identifiers, floor or location details, URLs, notes, raw states, traces, configurations or pending changes are shared.",
    "This covers registered areas in the hierarchy snapshot. Integration availability and configuration readiness do not verify physical behavior. Installed recipe configuration was not checked.",
    "The current question is sent with this context. Previous messages are excluded.",
  ];
  if (coverage.omitted > 0)
    omissions.push(`The report includes ${coverage.included} of ${coverage.areas} rooms. ${coverage.omitted} rooms are outside the request limit.`);
  const context = (rooms: object[], detail: "full" | "gap-tuples" | "summary", gapFactsOmitted = 0) => {
    const header = {
      report: "anonymous whole-home room report",
      coverage: { ...coverage, gapFactsOmitted },
      caveats: projection.caveats,
      detail,
      ...(detail === "gap-tuples" && { gapFields: ["outcome", "requirement", "issue"] }),
    };
    return redact(`${JSON.stringify(header).slice(0, -1)},\n"rooms":[\n${rooms.map((room) => JSON.stringify(room)).join(",\n")}\n]}`);
  };
  let content = context(included, "full");
  const summarized = content.length > MAX_CONTEXT_CHARS;
  let gapFactsOmitted = 0;
  if (summarized) {
    const compact = included.map(({ ref, priority, equipment, issues, next, gaps }) => ({
      ref,
      priority,
      equipment,
      issues,
      next,
      gaps: gaps.map(({ outcome, requirement, issue }) => [outcome, requirement, issue]),
    }));
    const count = compact.reduce((total, { gaps }) => total + gaps.length, 0);
    content = context(compact, "gap-tuples");
    if (content.length > MAX_CONTEXT_CHARS) {
      const limited = compact.map(({ gaps, ...room }) => ({ ...room, gaps: gaps.slice(0, 2) }));
      gapFactsOmitted = count - limited.reduce((total, { gaps }) => total + gaps.length, 0);
      content = context(limited, "gap-tuples", gapFactsOmitted);
    }
    if (content.length > MAX_CONTEXT_CHARS) {
      gapFactsOmitted = count;
      content = context(
        compact.map(({ ref, priority, equipment, issues, next }) => ({ ref, priority, equipment, issues, next })),
        "summary",
        gapFactsOmitted,
      );
    }
    omissions.push(
      "Room counts and issue categories are included. Per-room goal counts and helper statuses were omitted to stay within the 24,000-character limit.",
    );
    if (gapFactsOmitted > 0) omissions.push(`${gapFactsOmitted} specific prerequisite gaps were omitted to stay within the same limit.`);
  }
  if (content.length > MAX_CONTEXT_CHARS) throw new Error("The anonymous context exceeds the request limit.");
  const refs = new Set(included.map(({ ref }) => ref));
  const localRows = report.rooms.filter(({ ref }) => refs.has(ref)).sort((a, b) => a.ref - b.ref);
  const roomKey = localRows.map(({ ref, name }) => ({ ref, name }));
  const ai = settings.ai();
  const preview = {
    title: "Anonymous whole-home report",
    content,
    omissions,
    roomKey,
    roomReportCoverage: { totalRooms: coverage.areas, summarized, gapFactsOmitted },
  };
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ preview, areaOrder: localRows.map(({ areaId }) => areaId), delivery: [ai.enabled, ai.provider, ai.baseUrl, ai.models] }))
    .digest("hex");
  return { ...preview, fingerprint };
}
