import { useMemo } from "react";
import { organizeEntityType } from "../../shared/organize.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import { HelperConsumers } from "./helper-consumers.tsx";
import { helperEvidence } from "./helper-evidence-data.ts";
import { useTaxis, type Route } from "./state.tsx";
import { Button } from "./ui.tsx";

export function HelperEvidence({ h, entity, go, registry = false }: { h: Hierarchy; entity: EntityItem; go: (r: Route) => void; registry?: boolean }) {
  const { members, consumers, membershipUnknown } = useMemo(() => helperEvidence(h, entity), [h, entity]);
  const { changes } = useTaxis();
  const previewOnly = changes.some(
    (change) =>
      (change.kind === "helper" && change.op === "create" && change.targetId === entity.entityId) ||
      (change.kind === "entity" && change.after.new_entity_id === entity.entityId),
  );
  const broken = members.filter(({ state }) => state === "Missing");
  const unready = members.filter(({ state }) => state !== "Reporting" && state !== "Missing");
  const inspect = (item: EntityItem) => go({ page: "organize", type: organizeEntityType(item), id: item.entityId });
  return (
    <section aria-label={`Helper evidence for ${entity.name}`} className="grid min-w-0 gap-2 rounded-lg border border-line bg-surface p-3 text-xs">
      {registry && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="wrap-anywhere text-sm font-semibold">{entity.name}</h2>
            <code className="wrap-anywhere text-muted">{entity.entityId}</code>
          </div>
          <Button tone="ghost" onClick={() => go({ page: "parameters", tab: "helpers" })}>
            Open helper planner
          </Button>
        </div>
      )}
      <p className="wrap-anywhere text-muted">
        State · {entity.disabled ? "Disabled" : entity.restored ? "Restored state" : entity.state || "No state reported"}
      </p>
      {membershipUnknown && (
        <p className="text-warn">Home Assistant did not report members in the entity state. Check its configuration to verify its sources.</p>
      )}
      {broken.length > 0 && (
        <p className="text-warn">
          Verify the missing {broken.length === 1 ? "member’s" : "members’"} intended replacements in Home Assistant. If the group still serves the same
          purpose, keep its entity ID and review its consumers before changing membership.
        </p>
      )}
      {unready.length > 0 && (
        <p className="text-warn">Some registered members lack a usable state. Check their signal before treating the group’s state as a reliable summary.</p>
      )}
      {members.length > 0 && (
        <div>
          <h3 className="font-semibold">Reported members ({members.length})</h3>
          <ul className="mt-1 grid gap-1">
            {members.map(({ id, entity: member, state }) => (
              <li key={id} className="wrap-anywhere">
                {member ? (
                  <button type="button" className="text-left text-accent hover:underline" onClick={() => inspect(member)}>
                    {member.name}
                  </button>
                ) : (
                  <code>{id}</code>
                )}
                <span className={state === "Reporting" ? "text-muted" : "text-warn"}> · {state}</span>
                {member && <code className="ml-1 text-[11px] text-muted">{id}</code>}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <h3 className="font-semibold">Used as a member by ({consumers.length})</h3>
        {consumers.length > 0 ? (
          <ul className="mt-1 grid gap-1">
            {consumers.map((consumer) => (
              <li key={consumer.entityId}>
                <button type="button" className="wrap-anywhere text-left text-accent hover:underline" onClick={() => inspect(consumer)}>
                  {consumer.name}
                </button>
                <code className="ml-1 wrap-anywhere text-[11px] text-muted">{consumer.entityId}</code>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">No other helper lists this entity as a member.</p>
        )}
      </div>
      {!previewOnly && <HelperConsumers key={entity.entityId} entityId={entity.entityId} go={go} />}
    </section>
  );
}
