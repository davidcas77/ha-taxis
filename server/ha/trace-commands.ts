export const isAutomationItemId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,255}$/.test(id);
export const isTraceRunId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{32}$/.test(id);

export function assertAutomationTracePayload(type: "trace/list" | "trace/get", payload: Record<string, unknown>): void {
  const keys = type === "trace/list" ? ["domain", "item_id"] : ["domain", "item_id", "run_id"];
  if (
    Reflect.ownKeys(payload).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(payload, key)) ||
    payload.domain !== "automation" ||
    !isAutomationItemId(payload.item_id) ||
    (type === "trace/get" && !isTraceRunId(payload.run_id))
  ) {
    throw new Error("Refusing a trace read outside a specific automation and retained run.");
  }
}
