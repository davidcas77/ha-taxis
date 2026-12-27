import type { AreaReadiness, RoomAutomation } from "../../shared/guide.ts";
import type { RoomLightControllersResponse } from "../../shared/health/lights.ts";
import { cachedAreaCodes } from "../../shared/area-codes-cache.ts";
import type { NamingSettings } from "../../shared/naming.ts";
import { PLAN_ADVICE_COUNT_MAX, PLAN_ADVICE_OUTCOMES, type PlanAdviceOutcome, type PlanAdviceRequest } from "../../shared/plan-advice.ts";
import { automationEntity, automationIdFor } from "../../shared/recipes.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import type { LocatedObject, LocatedOpening } from "./floor-plan-geometry.ts";
import { planEntity, type PlanReading, type RoomOpportunity } from "./floor-plan-opportunities.ts";

type PlanningInput = {
  h: Hierarchy;
  room: RoomOpportunity;
  reading: PlanReading;
  assessment?: AreaReadiness | null;
  lightControllers?: RoomLightControllersResponse | null;
  naming?: NamingSettings | null;
};

type LinkState = "reporting" | "missing" | "wrongType" | "disabled" | "unavailable" | "unknown" | "mismatched";
type SignalEvidence = Record<Exclude<LinkState, "reporting">, number> & { placed: number; areaOnly: number; ambiguous: number };
export type FloorPlanRecommendation = {
  outcome: PlanAdviceOutcome;
  state: "prepare" | "verify" | "review-existing" | "blocked";
  recipe: "installed" | "queued" | "not-found" | "unknown";
  runtime: RoomAutomation["runtime"];
  reason: string;
  checks: string[];
  next: { areaId: string; outcome: PlanAdviceOutcome } | null;
};

const linkFailures = () => ({ missing: 0, wrongType: 0, disabled: 0, unavailable: 0, unknown: 0, mismatched: 0 });
const signalEvidence = (): SignalEvidence => ({ ...linkFailures(), placed: 0, areaOnly: 0, ambiguous: 0 });

function linkState(h: Hierarchy, entity: EntityItem | undefined, matches: boolean, areaId?: string): LinkState {
  if (!entity) return "missing";
  if (!matches) return "wrongType";
  if (!areaId || entity.areaId !== areaId) return "mismatched";
  if (entity.disabled || (entity.deviceId && Object.hasOwn(h.devices, entity.deviceId) && h.devices[entity.deviceId].disabled)) return "disabled";
  if (entity.state === "unavailable") return "unavailable";
  return entity.inRegistry && !entity.maintenance && !entity.restored && (entity.state === "on" || entity.state === "off") ? "reporting" : "unknown";
}

const individual = (entity: EntityItem) => entity.members.length === 0 && entity.platform !== "group" && entity.platform !== "template";
const actualPlacement = (object: LocatedObject["object"]) => !object.fixture && object.id.startsWith("placement:");
const placeIsHere = (item: LocatedObject, roomId: string) => item.roomIds.length === 1 && item.roomIds[0] === roomId;

function fixtureEvidence({ h, room: { floor, room, area }, reading }: PlanningInput, objects: readonly LocatedObject[]) {
  const counts = {
    drawn: 0,
    unlinked: 0,
    linked: 0,
    channels: 0,
    reporting: 0,
    repeatedChannels: 0,
    crossRoomChannels: 0,
    ambiguousChannels: 0,
    overlappingPositions: 0,
    switches: 0,
    ...linkFailures(),
  };
  const ids = new Set<string>();
  for (const { object, roomIds } of objects) {
    if (!object.fixture) continue;
    counts.drawn++;
    if (roomIds.length > 1) counts.overlappingPositions++;
    if (object.entityId) ids.add(object.entityId);
    else counts.unlinked++;
  }
  counts.linked = counts.drawn - counts.unlinked;
  counts.channels = ids.size;
  const usable = new Set<string>();
  for (const id of ids) {
    const bindings = reading.placements.get(id) ?? [];
    const crossRoom = bindings.some(({ floorId, item }) => item.roomIds.some((roomId) => floorId !== floor.id || roomId !== room.id));
    const ambiguous =
      reading.contacts.has(id) || bindings.some(({ floorId, item }) => floorId !== floor.id || !placeIsHere(item, room.id) || !item.object.fixture);
    if (crossRoom) counts.crossRoomChannels++;
    if (ambiguous) counts.ambiguousChannels++;
    else if (bindings.length > 1) counts.repeatedChannels++;
    const entity = planEntity(h, id);
    const light = entity?.domain === "light" && entity.role === "light";
    const rawSwitch = entity?.domain === "switch" && entity.role === "switch";
    const state = linkState(h, entity, Boolean(entity && individual(entity) && (light || rawSwitch)), area?.id);
    if (state !== "reporting") counts[state]++;
    else if (rawSwitch) counts.switches++;
    else if (!ambiguous) usable.add(id);
  }
  counts.reporting = usable.size;
  return { counts, usable, ids };
}

function activityEvidence({ h, room: { floor, room, area }, reading }: PlanningInput, objects: readonly LocatedObject[]) {
  const motion = signalEvidence();
  const presence = signalEvidence();
  const counts = { motion, presence, otherPlacementLinks: 0, missingPlacementLinks: 0 };
  const localLinks = new Set(objects.flatMap(({ object }) => (actualPlacement(object) && object.entityId ? [object.entityId] : [])));
  const usable = new Set<string>();
  for (const id of new Set([...(area?.entityIds ?? []), ...localLinks])) {
    const entity = planEntity(h, id);
    const role = entity?.role;
    if (role !== "motion" && role !== "presence") {
      if (localLinks.has(id)) {
        if (entity) counts.otherPlacementLinks++;
        else counts.missingPlacementLinks++;
      }
      continue;
    }
    const target = counts[role];
    const state = linkState(h, entity, Boolean(entity?.domain === "binary_sensor" && individual(entity)), area?.id);
    if (state !== "reporting") {
      target[state]++;
      continue;
    }
    const bindings = reading.placements.get(id) ?? [];
    const [bound] = bindings;
    if (!bindings.length && !reading.contacts.has(id)) target.areaOnly++;
    else if (
      bindings.length === 1 &&
      bound.floorId === floor.id &&
      placeIsHere(bound.item, room.id) &&
      actualPlacement(bound.item.object) &&
      !reading.contacts.has(id)
    )
      target.placed++;
    else {
      target.ambiguous++;
      continue;
    }
    usable.add(id);
  }
  return { counts, usable };
}

function contactKind(entity: EntityItem | undefined) {
  if (!entity || entity.domain !== "binary_sensor" || entity.role !== "opening" || !individual(entity)) return null;
  const kind = entity.deviceClassOverride ?? entity.deviceClass;
  return kind === "window" ? "window" : kind === "door" ? "door" : kind === "opening" ? "either" : null;
}

function openingType({ opening }: LocatedOpening) {
  if (opening.kind === "Window") return "window";
  return opening.kind === "Door" || opening.kind === "Sliding door" ? "door" : null;
}

function contactEvidence({ h, room: { floor, area }, reading }: PlanningInput, openings: readonly LocatedOpening[]) {
  const geometry = reading.floors.get(floor.id)!;
  const counts = { door: signalEvidence(), window: signalEvidence(), doors: 0, windows: 0, gapOpenings: 0, adjacent: 0, unassigned: 0 };
  const usable = new Set<string>();
  const adjacentAreas = new Map(floor.rooms.map(({ id, areaId }) => [id, areaId]));
  for (const located of openings) {
    const type = openingType(located);
    if (!type) continue;
    const { opening, roomIds } = located;
    if (type === "door") counts.doors++;
    else counts.windows++;
    const target = counts[type];
    const supported = opening.signals.filter(({ kind }) => kind === "Contact" || (type === "window" && kind === "Tilt"));
    const signals = new Set(supported.map(({ entityId }) => entityId));
    counts.gapOpenings++;
    if (located.geometry === "Unplaced" || located.geometry === "Ambiguous" || geometry.overlappingOpenings.has(opening.id) || signals.size > 1) {
      target.ambiguous++;
      continue;
    }
    const [id] = signals;
    if (!id) continue;
    if (reading.contacts.get(id) !== 1 || reading.placements.has(id)) {
      target.ambiguous++;
      continue;
    }
    const entity = planEntity(h, id);
    const kind = contactKind(entity);
    const matches = kind === type || kind === "either";
    const areaId = entity?.areaId ?? undefined;
    const inOpeningArea = areaId && roomIds.some((roomId) => adjacentAreas.get(roomId) === areaId && reading.areas.get(areaId) === 1);
    // Validate the live signal before describing a placement as an adjacent one.
    const state = linkState(h, entity, matches, inOpeningArea ? areaId : area?.id);
    if (state === "reporting" && areaId !== area?.id) counts.adjacent++;
    else if (state === "mismatched" && matches && entity?.areaId === null) counts.unassigned++;
    else if (state !== "reporting") target[state]++;
    else {
      counts.gapOpenings--;
      target.placed++;
      usable.add(id);
    }
  }
  for (const id of new Set(area?.entityIds ?? [])) {
    const entity = planEntity(h, id);
    const type = contactKind(entity);
    if (!type || type === "either" || reading.contacts.has(id)) continue;
    const state = linkState(h, entity, true, area?.id);
    if (reading.placements.has(id)) counts[type].ambiguous++;
    else if (state !== "reporting") counts[type][state]++;
    else {
      counts[type].areaOnly++;
      usable.add(id);
    }
  }
  return { counts, usable };
}

function zoneEvidence({ room: { floor, room }, reading }: PlanningInput, channels: number) {
  const geometry = reading.floors.get(floor.id)!;
  const neighbors = new Map<string, Set<string>>();
  const connect = (a: string, b: string) => {
    if (!neighbors.has(a)) neighbors.set(a, new Set());
    neighbors.get(a)!.add(b);
  };
  const openBoundaries = geometry.shared.filter(({ kind }) => kind === "Open passage").map(({ rooms }) => rooms);
  for (const { opening, geometry: span, roomIds } of geometry.openings) {
    if (opening.kind === "Passage" && span === "Shared span" && !geometry.overlappingOpenings.has(opening.id)) openBoundaries.push([roomIds[0], roomIds[1]]);
  }
  for (const [a, b] of openBoundaries) {
    connect(a, b);
    connect(b, a);
  }
  const connected = new Set<string>([room.id]);
  for (const id of connected) for (const neighbor of neighbors.get(id) ?? []) connected.add(neighbor);
  return { openPassages: neighbors.get(room.id)?.size ?? 0, connectedRooms: connected.size, mappedLightZones: channels };
}

function mappedRuleEvidence({ h, room: { area }, lightControllers, naming }: PlanningInput, ids: ReadonlySet<string>, assessment: AreaReadiness | null) {
  const fresh = lightControllers?.ok && lightControllers.readAt === h.fetchedAt ? lightControllers : null;
  const counts = {
    automatic: 0,
    manual: 0,
    disabled: 0,
    other: 0,
    unverified: 0,
    unreadable: fresh?.unreadable ?? null,
    complete: Boolean(fresh && !fresh.unreadable),
  };
  // The canonical recipe is represented separately using the recipe read.
  const code = area && naming ? cachedAreaCodes(h, naming)[area.id]?.code : undefined;
  const knownRecipe = assessment?.automations.find(({ key }) => key === "motion_lights")?.installed === true;
  const ownId = code && knownRecipe ? automationIdFor("motion_lights", code) : null;
  const ownEntityId = ownId ? automationEntity(h, ownId)?.entityId : undefined;
  for (const controller of fresh?.controllers ?? []) {
    if (ownId && (controller.id === ownId || controller.entityId === ownEntityId)) continue;
    const matched = controller.targets.filter(({ id }) => ids.has(id));
    if (!matched.length) continue;
    if (controller.state === "disabled") counts.disabled++;
    else if (controller.state === "unverified" || !matched.some(({ effects }) => effects.some((effect) => effect !== "possible"))) counts.unverified++;
    else if (controller.triggers.includes("motion")) counts.automatic++;
    else if (controller.triggers.length && controller.triggers.every((trigger) => trigger === "button")) counts.manual++;
    else counts.other++;
  }
  return counts;
}

function recipeEvidence(goal?: RoomAutomation): FloorPlanRecommendation["recipe"] {
  const cell = goal?.recipes.find(({ key }) => key === goal.key)?.cell;
  if (cell?.pending || cell?.status === "in-changes") return "queued";
  if (goal?.installed || cell?.installed || cell?.status === "installed") return "installed";
  return goal?.installed === false ? "not-found" : "unknown";
}

function recommend(
  input: PlanningInput,
  assessment: AreaReadiness | null,
  fixtures: ReturnType<typeof fixtureEvidence>,
  activity: ReturnType<typeof activityEvidence>,
  contacts: ReturnType<typeof contactEvidence>,
  zones: ReturnType<typeof zoneEvidence>,
  rules: ReturnType<typeof mappedRuleEvidence>,
) {
  const { area, areaIssue } = input.room;
  const motions = activity.counts.motion;
  const presence = activity.counts.presence;
  const openingCount = contacts.counts.doors + contacts.counts.windows;
  const fixture = fixtures.counts;
  const activityChecks = [
    "Walk into the room from each usual entry and confirm which signal starts occupancy.",
    "Sit still where the room is used, then leave and verify its hold and clear behavior.",
  ];
  if (motions.areaOnly || presence.areaOnly) activityChecks.push("Locate the area-only sensors and check what they can see before relying on them.");
  if (zones.connectedRooms > 1) activityChecks.push("Walk through the open passages and check for missed coverage or activity from adjoining rooms.");
  const lightChecks = [
    "Run one channel at a time and confirm exactly which fixtures switch on and off.",
    "Test a bright and dark entry, then check manual overrides and that the lights clear when the room is empty.",
  ];
  if (fixture.unlinked) lightChecks.push("Keep unlinked fixtures out of this plan until their channels have been identified.");
  if (fixture.repeatedChannels) lightChecks.push("Verify the fixture positions that share a channel together; they may switch as one circuit.");
  if (fixture.switches) lightChecks.push("Confirm what each raw switch controls before including it as a light.");
  const openingChecks = [
    "Open and close each chosen door or window and confirm the physical state, including any inverted contact.",
    "Test the reminder after the chosen delay and confirm it clears after the opening closes.",
  ];
  if (contacts.counts.door.areaOnly || contacts.counts.window.areaOnly)
    openingChecks.push("Identify the physical opening for any area-only contact you want to use.");
  if (!input.room.lux.length) lightChecks.push("Check daylight in the room before choosing a brightness condition.");
  const hasActivity = input.room.area?.entityIds.some((id) => {
    const role = planEntity(input.h, id)?.role;
    return role === "motion" || role === "presence";
  });
  const needs = {
    occupancy: { relevant: true, checks: activityChecks, candidates: { activity: activity.usable } },
    motion_lights: {
      relevant: fixture.drawn > 0,
      checks: [...lightChecks, ...activityChecks],
      candidates: { activity: activity.usable, lights: fixtures.usable },
    },
    left_open: { relevant: openingCount > 0 || contacts.usable.size > 0, checks: openingChecks, candidates: { contacts: contacts.usable } },
  };

  return PLAN_ADVICE_OUTCOMES.flatMap((outcome): FloorPlanRecommendation[] => {
    const goal = assessment?.automations.find(({ key }) => key === outcome);
    const recipe = recipeEvidence(goal);
    const runtime = goal?.runtime ?? "unknown";
    const { checks, candidates, relevant } = needs[outcome];
    if (!relevant && !goal?.selected && recipe !== "installed" && recipe !== "queued") return [];
    const next = area ? { areaId: area.id, outcome } : null;
    const row = (state: FloorPlanRecommendation["state"], reason: string, firstCheck?: string) => [
      { outcome, state, recipe, runtime, reason, checks: firstCheck ? [firstCheck, ...checks] : checks, next },
    ];
    if (!next) return row("blocked", areaIssue ?? "Verify the drawing’s Home Assistant area before preparing a rule.");
    if (recipe === "installed")
      return row("review-existing", `A Taxis recipe already exists. Its reported status is ${runtime}; inspect it and its traces before changing it.`);
    if (recipe === "queued") return row("review-existing", "A Taxis recipe is already queued. Review Changes before preparing another one.");
    if (outcome === "motion_lights" && (rules.automatic || rules.other || rules.unverified || rules.disabled)) {
      return row("review-existing", "Saved rules reach the mapped lights. Check their triggers, enablement and traces before preparing another lighting rule.");
    }
    if (outcome !== "left_open" && !activity.usable.size) {
      return row(
        "verify",
        hasActivity
          ? "Check the existing motion or presence inputs, their assignments and readings."
          : "No usable motion or presence source is evidenced in this room. Check its Home Assistant equipment and plan placements.",
      );
    }
    if (outcome === "motion_lights" && (!fixture.reporting || fixture.ambiguousChannels)) {
      return row("verify", "Resolve fixture links and competing placements before choosing the lighting outputs.");
    }
    if (outcome === "left_open" && !contacts.usable.size)
      return row("verify", "No usable door or window contact is assigned to this room. Check what each opening reports.");
    if (!goal || recipe === "unknown" || (outcome === "motion_lights" && !rules.complete)) {
      return row("verify", "Check the existing automation and its room requirements before preparing a new rule.");
    }
    if (goal.inactiveRecipes.length || goal.stage === "changes" || goal.required.some(({ status }) => status === "queued")) {
      return row("verify", "Review the room’s saved choices and queued changes before preparing this automation.");
    }
    const requiredCandidates: Partial<Record<string, ReadonlySet<string>>> = candidates;
    const unresolved = goal.required.find(({ key, usableEntityIds, status }) => {
      const local = requiredCandidates[key];
      return status !== "ready" || (local && !usableEntityIds.some((id) => local.has(id)));
    });
    if (unresolved) return row("verify", "The room’s current automation setup still has a prerequisite to check.", unresolved.advice);
    if (outcome === "occupancy")
      return row(
        "prepare",
        "A reporting motion or presence source matches this room’s occupancy requirements.",
        "Check for existing occupancy rules, flags and timers in the room before enabling another controller.",
      );
    if (outcome === "motion_lights") return row("prepare", "Reporting activity and mapped light channels match the room’s automatic lighting requirements.");
    return row(
      "prepare",
      "A reporting door or window contact matches this room’s reminder requirements.",
      "Check any existing reminders and choose which openings warrant an alert.",
    );
  });
}

export function buildFloorPlanRoomPlanning(input: PlanningInput) {
  const {
    room: { floor, room, area, areaStatus },
    reading,
  } = input;
  const geometry = reading.floors.get(floor.id)!;
  const objects = geometry.objects.filter(({ roomIds }) => roomIds.includes(room.id));
  const openings = geometry.openings.filter(({ roomIds }) => roomIds.includes(room.id));
  const assessment = area && input.assessment?.areaId === area.id ? input.assessment : null;
  const fixtures = fixtureEvidence(input, objects);
  const activity = activityEvidence(input, objects);
  const contacts = contactEvidence(input, openings);
  const zones = zoneEvidence(input, fixtures.counts.reporting);
  const rules = mappedRuleEvidence(input, fixtures.ids, assessment);
  const recommendations = recommend(input, assessment, fixtures, activity, contacts, zones, rules);
  return {
    areaStatus,
    fixtures: fixtures.counts,
    activity: activity.counts,
    contacts: contacts.counts,
    zones,
    rules,
    recommendations,
    eligibleOutcomes: recommendations.filter(({ state }) => state === "prepare").map(({ outcome }) => outcome),
  };
}

export type FloorPlanRoomPlanning = ReturnType<typeof buildFloorPlanRoomPlanning>;

export function projectFloorPlanAdvice(plan: FloorPlanRoomPlanning): PlanAdviceRequest | null {
  const outcomes = PLAN_ADVICE_OUTCOMES.filter((outcome) => plan.eligibleOutcomes.includes(outcome));
  if (plan.areaStatus !== "linked" || !outcomes.length) return null;
  const cap = (count: number) => Math.min(PLAN_ADVICE_COUNT_MAX, count);
  const { fixtures, activity, contacts, zones, rules } = plan;
  const existing =
    plan.recommendations.some(({ recipe }) => recipe === "installed") || rules.automatic + rules.manual + rules.disabled + rules.other + rules.unverified > 0;
  return {
    outcomes,
    evidence: {
      placements: cap(fixtures.drawn),
      channels: cap(fixtures.channels),
      sharedChannels: cap(fixtures.repeatedChannels),
      ambiguousChannels: cap(fixtures.ambiguousChannels),
      placedMotion: cap(activity.motion.placed),
      areaMotion: cap(activity.motion.areaOnly),
      placedPresence: cap(activity.presence.placed),
      areaPresence: cap(activity.presence.areaOnly),
      placedContacts: cap(contacts.door.placed + contacts.window.placed),
      areaContacts: cap(contacts.door.areaOnly + contacts.window.areaOnly),
      openPassages: cap(zones.openPassages),
      coverage: !rules.complete || fixtures.unlinked || fixtures.ambiguousChannels || contacts.gapOpenings ? "partial" : "checked",
      existingRules: existing ? "present" : rules.complete ? "none-reported" : "unknown",
    },
  };
}
