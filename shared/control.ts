// Switching automations on and off, and the Home Assistant calls that do it.
// Pure: the server decides with it. The page sends an intent, never a service
// name. socket.ts checks every call again (CONTROL_SERVICES).

export const CONTROL_INTENTS = ["on", "off"] as const;
export type ControlIntent = (typeof CONTROL_INTENTS)[number];
export type ControlRequest = { intent: ControlIntent; entityIds: string[] };
export type ControlResponse = { ok: true } | { ok: false; error: string };

export type ControlEntity = { domain: string; disabled: boolean };
export type ControlCall = { domain: string; service: string; entityIds: string[]; data?: Record<string, unknown> };
export type ControlPlan = { ok: true; calls: ControlCall[] } | { ok: false; error: string };

const PER_CALL = 100;

/** What to call for a request, or why not. */
export function controlCalls(request: ControlRequest, entities: Readonly<Record<string, ControlEntity | undefined>>): ControlPlan {
  const { intent, entityIds } = request;
  const no = (error: string): ControlPlan => ({ ok: false, error });
  for (const id of entityIds) {
    const entity = Object.hasOwn(entities, id) ? entities[id] : undefined;
    if (!entity) return no("Taxis can't find one of those automations. Reload the page.");
    if (entity.disabled) return no("One of those automations is disabled in Home Assistant.");
    if (entity.domain !== "automation") return no("Taxis only switches automations on and off.");
  }
  if (entityIds.length === 0) return no("Nothing was chosen.");

  const calls: ControlCall[] = [];
  for (let i = 0; i < entityIds.length; i += PER_CALL)
    calls.push({
      domain: "automation",
      service: intent === "on" ? "turn_on" : "turn_off",
      entityIds: entityIds.slice(i, i + PER_CALL),
      ...(intent === "off" ? { data: { stop_actions: true } } : {}),
    });
  return { ok: true, calls };
}
