import { homeKitEventSource, numberedHomeKitTrigger, type ButtonControl, type ButtonExisting, type ButtonGesture } from "./buttons.ts";

// Both layouts use the same groups. A button can report several triggers for
// one press type, and each trigger keeps its own assignments and handlers.

export type MatrixCell<B> = {
  gesture: ButtonGesture;
  // Taxis's own assignments on this gesture.
  bindings: B[];
  // Automations of the user's that already handle this gesture (not Taxis's).
  external: ButtonExisting[];
};

export type ButtonMatrix<B> = {
  pressTypes: string[];
  buttons: { id: string; label: string; presses: ReadonlyMap<string, MatrixCell<B>[]> }[];
  // Presses with an assignment or Home Assistant handler and presses without one.
  counts: { assigned: number; empty: number };
};

// Single before double before long, whatever order the integration lists them
// in; a name this does not know keeps its place after the known ones.
const PRESS_ORDER: RegExp[] = [/^(single|short|press|initial|click)/i, /^double/i, /^triple/i, /^quad/i, /^(long|hold)/i, /release/i];
export const pressRank = (label: string): number => {
  const i = PRESS_ORDER.findIndex((re) => re.test(label));
  return i < 0 ? PRESS_ORDER.length : i;
};

function buttonGroup(gesture: ButtonGesture): { id: string; label: string } {
  const owner = gesture.sourceControlId ?? "";
  if (gesture.physicalButton !== undefined)
    return { id: JSON.stringify([owner, "channel", gesture.physicalButton]), label: `Button ${gesture.physicalButton}` };
  // Original names, user names and entity IDs can coincide across HomeKit
  // events. Without channel proof these remain distinct sources.
  const entity = gesture.eventEntity ?? (gesture.sourceControlId ? gesture.enumSensor : undefined);
  if ((gesture.sourceIntegration === "homekit_controller" || gesture.sourceControlId) && entity)
    return { id: JSON.stringify([owner, "entity", entity]), label: gesture.button };
  return { id: JSON.stringify([owner, "label", gesture.button]), label: gesture.button };
}

export function buttonMatrix<B extends { gestureKey: string }>(
  gestures: readonly ButtonGesture[],
  bindings: readonly B[],
  existing: Record<string, ButtonExisting[]>,
): ButtonMatrix<B> {
  const pressTypes = new Set<string>();
  const buttons = new Map<string, ButtonMatrix<B>["buttons"][number] & { presses: Map<string, MatrixCell<B>[]> }>();
  for (const gesture of gestures) {
    const group = buttonGroup(gesture);
    const button = buttons.get(group.id) ?? { ...group, presses: new Map<string, MatrixCell<B>[]>() };
    buttons.set(group.id, button);
    const { presses } = button;
    pressTypes.add(gesture.gesture);
    const cell: MatrixCell<B> = {
      gesture,
      bindings: bindings.filter((b) => b.gestureKey === gesture.key),
      external: (existing[gesture.key] ?? []).filter((a) => !a.managed),
    };
    const sources = presses.get(gesture.gesture) ?? [];
    sources.push(cell);
    presses.set(gesture.gesture, sources);
  }
  const labels = new Map<string, number>();
  for (const { label } of buttons.values()) labels.set(label, (labels.get(label) ?? 0) + 1);
  let assigned = 0;
  let empty = 0;
  for (const button of buttons.values()) {
    const { label, presses } = button;
    const gesture = presses.values().next().value?.[0]?.gesture;
    if ((labels.get(label) ?? 0) > 1 && gesture && gesture.physicalButton === undefined) {
      button.label = `${label} · ${gesture.eventEntity ?? gesture.enumSensor ?? gesture.sourceIntegration ?? gesture.source}`;
    }
    for (const sources of presses.values()) {
      if (sources.some((cell) => cell.bindings.length || cell.external.length)) assigned++;
      else empty++;
    }
  }
  // Array.prototype.sort is stable, so equals stay in the order they came.
  return {
    pressTypes: [...pressTypes].sort((a, b) => pressRank(a) - pressRank(b)),
    buttons: [...buttons.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
    counts: { assigned, empty },
  };
}

// Native trigger numbers, event entity labels and companion input labels belong to
// different source records until Home Assistant provides a direct correspondence.
export function controlButtonMatrices<B extends { gestureKey: string }>(control: ButtonControl, bindings: readonly B[]) {
  const companion = control.companionControl?.id;
  const hasNumberedTriggers = control.gestures.some((g) => (companion === undefined || g.sourceControlId !== companion) && numberedHomeKitTrigger(g));
  const primary: ButtonGesture[] = [];
  const homeKitEvents: ButtonGesture[] = [];
  const aqaraLan: ButtonGesture[] = [];
  for (const gesture of control.gestures) {
    if (hasNumberedTriggers && companion && gesture.sourceControlId === companion) aqaraLan.push(gesture);
    else if (hasNumberedTriggers && homeKitEventSource(gesture)) homeKitEvents.push(gesture);
    else primary.push(gesture);
  }
  return {
    primary: buttonMatrix(primary, bindings, control.existing),
    homeKitEvents: buttonMatrix(homeKitEvents, bindings, control.existing),
    aqaraLan: buttonMatrix(aqaraLan, bindings, control.existing),
  };
}
