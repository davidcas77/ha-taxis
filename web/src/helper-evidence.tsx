import { useMemo, type ReactNode } from "react";
import { entityStateText } from "../../shared/device-tree.ts";
import { helperKind } from "../../shared/helper-kind.ts";
import { isMotionGroup } from "../../shared/motion-group-observation.ts";
import { organizeEntityType } from "../../shared/organize.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import { HelperConsumers } from "./helper-consumers.tsx";
import { helperEvidence } from "./helper-evidence-data.ts";
import { OpenHomeAssistantHelpers } from "./helper-evidence-link.tsx";
import { HelperEvidenceObservation } from "./helper-evidence-observation.tsx";
import { HelperGroupRecovery } from "./helper-group-recovery.tsx";
import { HelperTemplateInputs } from "./helper-template-inputs.tsx";
import { useTaxis, type Route } from "./state.tsx";
import { Button } from "./ui.tsx";

// A member's own state: "On", "Off", "21.5 °C".
const reported = (member: EntityItem) => {
  const text = entityStateText(member);
  return text.charAt(0).toUpperCase() + text.slice(1);
};

function UsedBy({ consumers, inspect, children }: { consumers: EntityItem[]; inspect: (item: EntityItem) => void; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <h3 className="font-semibold">Used by</h3>
      {consumers.length > 0 ? (
        <ul className="grid gap-1">
          {consumers.map((consumer) => (
            <li key={consumer.entityId}>
              <button type="button" className="wrap-anywhere text-left text-accent hover:underline" onClick={() => inspect(consumer)}>
                {consumer.name}
              </button>
              <span className="text-muted"> · {helperKind(consumer).label}</span>
              <code className="ml-1 wrap-anywhere text-[11px] text-muted">{consumer.entityId}</code>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted">No other helper lists this entity as a member.</p>
      )}
      {children}
    </div>
  );
}

export function HelperEvidence({ h, entity, go, registry = false }: { h: Hierarchy; entity: EntityItem; go: (r: Route) => void; registry?: boolean }) {
  const { members, consumers, membershipUnknown } = useMemo(() => helperEvidence(h, entity), [h, entity]);
  const { changes } = useTaxis();
  const previewOnly = changes.some(
    (change) =>
      (change.kind === "helper" && change.op === "create" && change.targetId === entity.entityId) ||
      (change.kind === "entity" && change.after.new_entity_id === entity.entityId),
  );
  const membershipPending = changes.some((change) => change.kind === "helper" && change.targetId === entity.entityId && "entities" in change.after);
  const broken = members.filter(({ state }) => state === "Missing");
  const unready = members.filter(({ state }) => state !== "Reporting" && state !== "Missing");
  const inspect = (item: EntityItem) => go({ page: "organize", type: organizeEntityType(item), id: item.entityId });
  const kind = helperKind(entity, (id) => Object.hasOwn(h.entities, id));
  const membersTitle = kind.members
    ? `${kind.members.many[0].toUpperCase()}${kind.members.many.slice(1)} in this group`
    : entity.platform === "group"
      ? "Members of this group"
      : "Inputs";
  const usedBy = (
    <UsedBy consumers={consumers} inspect={inspect}>
      {!previewOnly && <HelperConsumers key={entity.entityId} entityId={entity.entityId} go={go} />}
    </UsedBy>
  );
  return (
    <section aria-label={`Helper evidence for ${entity.name}`} className="grid min-w-0 gap-2 rounded-lg border border-line bg-surface p-3 text-xs">
      {registry && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="wrap-anywhere text-sm font-semibold">{entity.name}</h2>
            <p className="font-medium">{kind.label}</p>
            <code className="wrap-anywhere text-muted">{entity.entityId}</code>
          </div>
          <Button tone="ghost" onClick={() => go({ page: "parameters", tab: "helpers" })}>
            Open helper planner
          </Button>
        </div>
      )}
      {!registry && <p className="font-medium">{kind.label}</p>}
      {kind.means && <p>{kind.means}</p>}
      <p className="wrap-anywhere text-muted">
        State · {entity.disabled ? "Disabled" : entity.restored ? "Restored state" : entity.state || "No state reported"}
      </p>
      {membershipUnknown && (
        <p className="text-warn">
          Home Assistant did not report a member list. Check the helper's configuration to verify its sources.{" "}
          {entity.configEntryId && <OpenHomeAssistantHelpers />}
        </p>
      )}
      {entity.platform !== "group" && broken.length > 0 && (
        <p className="text-warn">Verify the missing inputs in Home Assistant and review the helper's consumers before changing its sources.</p>
      )}
      {entity.platform !== "group" && unready.length > 0 && (
        <p className="text-warn">Some registered inputs lack a usable state. Check their signals before relying on the helper's state.</p>
      )}
      {members.length > 0 && (
        <div>
          <h3 className="font-semibold">
            {membersTitle} ({members.length})
          </h3>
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
                <span className={state === "Reporting" ? "text-muted" : "text-warn"}> · {state === "Reporting" && member ? reported(member) : state}</span>
                {member && <code className="ml-1 text-[11px] text-muted">{id}</code>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {entity.platform === "template" && (
        <HelperTemplateInputs key={entity.entityId} h={h} changes={changes} hasHelperSettings={Boolean(entity.configEntryId)} inspect={inspect} />
      )}
      {!previewOnly && entity.platform === "group" ? (
        <HelperGroupRecovery h={h} group={entity} members={members} go={go}>
          {usedBy}
        </HelperGroupRecovery>
      ) : (
        usedBy
      )}
      {!previewOnly && !membershipPending && isMotionGroup(entity, h) && (
        <HelperEvidenceObservation key={JSON.stringify([entity.entityId, entity.members])} h={h} group={entity} />
      )}
    </section>
  );
}
