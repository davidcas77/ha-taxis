import type { HealthFinding, HealthReferenceReview } from "../../shared/health.ts";
import type { ConfigEntryItem, EntityItem, Hierarchy } from "../../shared/types.ts";

const contactClasses = ["door", "window", "opening", "garage_door"];
const classesByName: Record<string, readonly string[]> = {
  contact: contactClasses,
  opening: contactClasses,
  door: ["door", "opening", "garage_door"],
  window: ["window", "opening"],
  motion: ["motion"],
  presence: ["occupancy", "presence"],
  occupancy: ["occupancy", "presence"],
  moisture: ["moisture"],
  leak: ["moisture"],
  temperature: ["temperature"],
  humidity: ["humidity"],
  lux: ["illuminance"],
  illuminance: ["illuminance"],
};
const outputDomains = new Set(["light", "switch", "fan", "lock", "cover"]);
const ignoredWords = new Set([
  "binary",
  "sensor",
  "contact",
  "opening",
  "motion",
  "door",
  "window",
  "light",
  "switch",
  "fan",
  "lock",
  "cover",
  "room",
  "old",
  "new",
  "main",
  "demo",
]);
const contactWords = ["contact", "opening", "door", "window"];
const genericLocationWords = new Set([
  "floor",
  "stairs",
  "staircase",
  "entry",
  "entrance",
  "side",
  "front",
  "back",
  "left",
  "right",
  "inside",
  "outside",
  "second",
  "first",
  "ground",
  "upper",
  "lower",
  "north",
  "south",
  "east",
  "west",
  "home",
  "spare",
  "primary",
  "device",
]);
const failedSetupStates = new Set(["setup_retry", "setup_error", "migration_error"]);
const entityPattern = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/;

export type ReferenceRule = {
  item: NonNullable<HealthFinding["item"]>;
  rows: HealthReferenceReview["locations"];
  otherUses: boolean;
  areaIds: string[];
  otherMissingIds: string[];
};

export type ReferenceCandidate = {
  entity: EntityItem;
  entry: ConfigEntryItem | undefined;
  roomMatch: boolean;
  type: string;
  sharedWords: string[];
  warnings: string[];
};

export function rulesUsingMissingReference(findings: readonly HealthFinding[], id: string): ReferenceRule[] {
  const rules = new Map<string, ReferenceRule>();
  for (const finding of findings) {
    if (!finding.item || !["references", "conditions"].includes(finding.check)) continue;
    const missingIds = finding.entities ?? (finding.entity ? [finding.entity] : []);
    if (!missingIds.includes(id)) continue;
    const review = finding.referenceReview?.[id];
    const key = finding.item.kind + ":" + finding.item.id;
    const rule = rules.get(key) ?? { item: finding.item, rows: [], otherUses: false, areaIds: [], otherMissingIds: [] };
    const exact = review?.locations ?? [];
    for (const row of exact) if (!rule.rows.some((existing) => existing.path === row.path && existing.role === row.role)) rule.rows.push(row);
    rule.otherUses ||= !exact.length || review?.otherUses === true;
    if (finding.area && !rule.areaIds.includes(finding.area)) rule.areaIds.push(finding.area);
    for (const otherId of missingIds) if (otherId !== id && !rule.otherMissingIds.includes(otherId)) rule.otherMissingIds.push(otherId);
    rules.set(key, rule);
  }
  return [...rules.values()];
}

const words = (value: string) =>
  value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
const readable = (value: string) => value.replaceAll("_", " ");

function repeatedLetterHint(part: string) {
  for (let index = 1; index < part.length; index += 1) {
    if (part[index - 1] !== part[index]) continue;
    const collapsed = part.slice(0, index) + part.slice(index + 1);
    if (contactWords.includes(collapsed)) return collapsed;
  }
  return undefined;
}

export function inspectReferenceCandidates(h: Hierarchy, oldId: string, rules: readonly ReferenceRule[]) {
  const [domain, suffix] = oldId.split(".");
  if (!entityPattern.test(oldId) || Object.hasOwn(h.entities, oldId)) return { candidates: [], ruleRoom: undefined, weakContact: undefined };

  const ruleRooms = new Set(rules.flatMap((rule) => rule.areaIds));
  const areaId = ruleRooms.size === 1 && rules.every((rule) => rule.areaIds.length === 1) ? [...ruleRooms][0] : undefined;
  const ruleRoom = areaId && Object.hasOwn(h.areas, areaId) ? h.areas[areaId] : undefined;
  const oldWords = words(suffix);
  const typeHints = oldWords.flatMap((part) => (Object.hasOwn(classesByName, part) ? [classesByName[part]] : []));
  const typo = domain === "binary_sensor" && !typeHints.length ? oldWords.map(repeatedLetterHint).find(Boolean) : undefined;
  const classes = (typo && classesByName[typo]) || typeHints[0]?.filter((value) => typeHints.every((hint) => hint.includes(value))) || [];
  const significant = new Set(oldWords.filter((part) => part.length >= 3 && !ignoredWords.has(part) && !repeatedLetterHint(part)));
  const [soleWord] = significant;
  const singleWordSearch = typo && !ruleRoom && significant.size === 1 && soleWord.length >= 4 && !genericLocationWords.has(soleWord);
  const sensor = domain === "binary_sensor" || domain === "sensor";
  if (!sensor && !outputDomains.has(domain)) return { candidates: [], ruleRoom, weakContact: undefined };

  const candidates: ReferenceCandidate[] = [];
  const singleWordMatches: { candidate: ReferenceCandidate; corroborated: boolean }[] = [];
  for (const entity of Object.values(h.entities)) {
    if (entity.domain !== domain || !entity.inRegistry || !entityPattern.test(entity.entityId) || entity.maintenance || entity.members.length) continue;
    if (entity.categoryScope === "helpers" || entity.platform === "group" || entity.platform === "template") continue;
    const device = entity.deviceId ? h.devices[entity.deviceId] : undefined;
    if (!device || device.isService) continue;
    const roomMatch = Boolean(ruleRoom && entity.areaId === ruleRoom.id);
    const idWords = new Set(words(entity.entityId.split(".")[1]).filter((part) => significant.has(part)));
    const nameWords = new Set(words(entity.name).filter((part) => significant.has(part)));
    const sharedWords = [...(idWords.size >= nameWords.size ? idWords : nameWords)];
    const deviceClass = entity.deviceClassOverride ?? entity.deviceClass;
    const typeMatch = sensor ? Boolean(deviceClass && classes.includes(deviceClass)) : true;
    if (!typeMatch || (!roomMatch && !sharedWords.length) || (!sensor && !sharedWords.length)) continue;
    const weak = Boolean(typo && sharedWords.length < 2);
    if (weak && !(singleWordSearch && idWords.has(soleWord))) continue;

    const entry = entity.configEntryId && Object.hasOwn(h.configEntries, entity.configEntryId) ? h.configEntries[entity.configEntryId] : undefined;
    const classConflict = Boolean(entity.deviceClassOverride && entity.deviceClass && entity.deviceClassOverride !== entity.deviceClass);
    const warnings: string[] = [];
    if (typo) warnings.push("The saved ID may contain a repeated letter in “" + typo + "”. Confirm which device it meant in Home Assistant.");
    if (!ruleRoom) warnings.push("No shared room is recorded for the affected rules.");
    else if (!roomMatch) warnings.push("Assigned outside the affected rules’ room or unassigned.");
    else if (device.areaId && device.areaId !== ruleRoom.id) warnings.push("Device and entity room assignments differ.");
    if (classConflict) warnings.push("The configured class and the current reported class differ.");
    if (entity.disabled || device.disabled) warnings.push("Entity or device is disabled.");
    if (entity.hidden) warnings.push("Entity is hidden.");
    if (entity.restored) warnings.push("State was restored; a fresh reading is needed.");
    if (entity.state === "unavailable") warnings.push("Unavailable at this read.");
    else if (entity.state === null || entity.state === "unknown") warnings.push("No usable state at this read.");
    else if (domain === "binary_sensor" && entity.state !== "on" && entity.state !== "off") warnings.push("No on or off state at this read.");
    if (entry?.disabledBy) warnings.push("Integration is disabled.");
    else if (entry && entry.state !== "loaded") warnings.push("Integration status is " + readable(entry.state) + ".");
    else if (!entry) warnings.push("Integration status could not be verified.");

    const candidate = { entity, entry, roomMatch, type: readable(deviceClass ?? domain), sharedWords, warnings };
    if (!weak) candidates.push(candidate);
    else {
      const corroborated = Boolean(
        !entity.disabled &&
        !device.disabled &&
        !entity.hidden &&
        !entity.restored &&
        !classConflict &&
        entity.state === "unavailable" &&
        entry &&
        !entry.disabledBy &&
        failedSetupStates.has(entry.state),
      );
      singleWordMatches.push({ candidate, corroborated });
    }
  }
  candidates.sort(
    (a, b) =>
      Number(Boolean(a.warnings.length)) - Number(Boolean(b.warnings.length)) ||
      b.sharedWords.length - a.sharedWords.length ||
      Number(b.roomMatch) - Number(a.roomMatch) ||
      a.entity.entityId.localeCompare(b.entity.entityId),
  );
  const weakContact =
    candidates.length === 0 && singleWordMatches.length === 1 && singleWordMatches[0].corroborated ? singleWordMatches[0].candidate : undefined;
  return { candidates, ruleRoom, weakContact };
}

export function sameReferenceRead(hierarchyRead: string, reportRead: string | null, checking: boolean) {
  return !checking && Boolean(reportRead && Number.isFinite(Date.parse(hierarchyRead)) && Date.parse(hierarchyRead) === Date.parse(reportRead));
}
